import { join } from "node:path";
import { Option, Schema } from "effect";
import { firstLine, scanLines, writeInSlices } from "./scan.ts";
import type { UsageRow, UsageWriter } from "./writer.ts";

export const FX_SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;

const scan = {
  markers: [
    '"kind":"session_created"',
    '"key":"prefs"',
    '"key":"usage"',
    '"kind":"snapshot"',
    '"type":"model_call"',
  ],
};

const count = Schema.optional(Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))));

const Tokens = Schema.Struct({
  input_tokens: count,
  output_tokens: count,
  cache_read_tokens: count,
  cache_write_tokens: count,
  reasoning_tokens: count,
});

const Prefs = Schema.Struct({ fast_mode: Schema.optional(Schema.Boolean) });

const SessionCreated = Schema.Struct({
  kind: Schema.Literal("session_created"),
  id: Schema.optional(Schema.NonEmptyString),
  parent: Schema.optional(Schema.NullOr(Schema.NonEmptyString)),
});

const UsageSet = Schema.Struct({
  kind: Schema.Literal("set"),
  key: Schema.Literal("usage"),
  ts: Schema.Int,
  value: Tokens,
});

const PrefsSet = Schema.Struct({
  kind: Schema.Literal("set"),
  key: Schema.Literal("prefs"),
  value: Prefs,
});

const Snapshot = Schema.Struct({
  kind: Schema.Literal("snapshot"),
  state: Schema.Struct({ prefs: Schema.optional(Prefs) }),
});

const ModelCall = Schema.Struct({
  kind: Schema.Literal("item"),
  type: Schema.Literal("model_call"),
  seq: Schema.optional(Schema.Int),
  ts: Schema.Int,
  data: Schema.Struct({
    purpose: Schema.optional(Schema.String),
    at_ms: Schema.optional(Schema.NullOr(Schema.Int)),
    generation_id: Schema.optional(Schema.NullOr(Schema.String)),
    model: Schema.optional(Schema.NullOr(Schema.String)),
    served_model: Schema.optional(Schema.NullOr(Schema.String)),
    input_tokens: count,
    output_tokens: count,
  }),
});

const decodeLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Union([SessionCreated, UsageSet, PrefsSet, Snapshot, ModelCall]))
);

const decodeHeader = Schema.decodeUnknownOption(Schema.fromJsonString(SessionCreated));

const Totals = Schema.Struct({
  input: Schema.Int,
  output: Schema.Int,
  cacheRead: Schema.Int,
  cacheWrite: Schema.Int,
  reasoning: Schema.Int,
});

const Pending = Totals.mapFields((fields) => ({ ...fields, ts: Schema.Int, fast: Schema.Boolean }));

const Saved = Schema.Struct({
  id: Schema.String,
  parent: Schema.NullOr(Schema.String),
  fast: Schema.Boolean,
  totals: Totals,
  pending: Schema.Array(Pending),
  seen: Schema.Array(Schema.String),
});

const decodeSaved = Schema.decodeUnknownOption(Schema.fromJsonString(Saved));

type Pending = typeof Pending.Type;

const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };

const stateAt = (id: string, encoded: string | null) => {
  const saved = Option.getOrUndefined(decodeSaved(encoded));

  return {
    id: saved?.id ?? id,
    parent: saved?.parent ?? null,
    fast: saved?.fast ?? false,
    totals: saved?.totals ?? zero,
    pending: [...(saved?.pending ?? [])],
    seen: new Set(saved?.seen),
  };
};

type State = ReturnType<typeof stateAt>;

const rememberDelta = (state: State, { ts, value }: typeof UsageSet.Type) => {
  const totals = {
    input: value.input_tokens ?? 0,
    output: value.output_tokens ?? 0,
    cacheRead: value.cache_read_tokens ?? 0,
    cacheWrite: value.cache_write_tokens ?? 0,
    reasoning: value.reasoning_tokens ?? 0,
  };

  const previous = state.totals;

  const delta = {
    input: Math.max(0, totals.input - previous.input),
    output: Math.max(0, totals.output - previous.output),
    cacheRead: Math.max(0, totals.cacheRead - previous.cacheRead),
    cacheWrite: Math.max(0, totals.cacheWrite - previous.cacheWrite),
    reasoning: Math.max(0, totals.reasoning - previous.reasoning),
  };

  state.totals = totals;

  if (Object.values(delta).some((n) => n > 0))
    state.pending.push({ ...delta, ts, fast: state.fast });
};

const takeDelta = (state: State, input: number, output: number) => {
  const at = state.pending.findIndex((entry) => entry.input === input && entry.output === output);

  return at < 0 ? undefined : state.pending.splice(at, 1)[0];
};

type Entry = { readonly row: Omit<UsageRow, "native">; readonly key: string };

const callKey = ({ seq, data }: typeof ModelCall.Type, offset: number, model: string) => {
  if (data.generation_id) return `generation\u0000${data.generation_id}`;

  // Re-emitted calls can get a new seq and log-item timestamp, but keep at_ms.
  if (data.at_ms != null)
    return `time\u0000${data.at_ms}\u0000${model}\u0000${data.input_tokens ?? 0}\u0000${data.output_tokens ?? 0}`;

  return seq === undefined ? `offset\u0000${offset}` : `seq\u0000${seq}`;
};

const formatRow = (base: string, ts: number, delta: Pending): Entry["row"] => {
  const cacheRead = Math.min(delta.cacheRead, delta.input);
  const cacheWrite = Math.min(delta.cacheWrite, delta.input - cacheRead);

  return {
    harness: "fx",
    ts,
    model: delta.fast ? `${base}-fast` : base,
    input: delta.input - cacheRead - cacheWrite,
    cacheRead,
    cacheWrite,
    cacheWrite1h: 0,
    output: delta.output,
    reasoning: delta.reasoning,
    context: delta.input,
    cost: null,
  };
};

const countCall = (
  state: State,
  call: typeof ModelCall.Type,
  offset: number
): Entry | undefined => {
  const { data, ts } = call;
  const input = data.input_tokens ?? 0;
  const output = data.output_tokens ?? 0;
  const base = data.served_model ?? data.model ?? "unknown";
  const key = callKey(call, offset, base);

  // Interrupted Turn replays have no corresponding set:usage and must not take a new delta.
  if (input + output === 0 || state.seen.has(key)) return undefined;

  const delta =
    data.purpose === "compaction"
      ? { ...zero, input, output, ts, fast: state.fast }
      : takeDelta(state, input, output);

  if (delta === undefined) return undefined;

  state.seen.add(key);

  return {
    key: `fx\u0000${state.id}\u0000${key}`,
    row: formatRow(base, data.at_ms ?? delta.ts, delta),
  };
};

const parseLine = (state: State, line: string, offset: number): Entry | undefined => {
  const record = Option.getOrUndefined(decodeLine(line));

  if (record === undefined) return undefined;

  switch (record.kind) {
    case "session_created":
      state.id = record.id ?? state.id;
      state.parent = record.parent ?? null;
      break;
    case "snapshot":
      state.fast = record.state.prefs?.fast_mode === true;
      break;
    case "set":
      if (record.key === "usage") rememberDelta(state, record);
      else state.fast = record.value.fast_mode === true;
      break;
    case "item":
      return countCall(state, record, offset);
  }

  return undefined;
};

const parentOf = async (root: string, id: string) => {
  const line = await firstLine(join(root, id, "log.jsonl")).catch(() => null);

  return Option.getOrUndefined(decodeHeader(line))?.parent ?? null;
};

const rootSession = async (root: string, { id, parent }: State) => {
  const seen = new Set([id]);
  let native = id;
  let next = parent;

  while (next !== null && FX_SESSION_ID.test(next) && !seen.has(next)) {
    native = next;
    seen.add(next);
    next = await parentOf(root, next);
  }

  return native;
};

export const indexFxFile = async (
  writer: UsageWriter,
  file: { readonly path: string; readonly root: string; readonly native: string },
  from: number,
  size: number,
  saved: string | null
) => {
  const state = stateAt(file.native, saved);
  const entries: Array<Entry> = [];

  const { offset } = await scanLines(file.path, from, size, scan, (line, lineOffset) => {
    const entry = parseLine(state, line, lineOffset);

    if (entry !== undefined) entries.push(entry);

    return false;
  });

  if (entries.length > 0) {
    const native = await rootSession(file.root, state);
    await writeInSlices(entries, writer.transaction, ({ row, key }) =>
      writer.insertUsage({ ...row, native }, key)
    );
  }

  return { offset, state: JSON.stringify({ ...state, seen: [...state.seen] }) };
};
