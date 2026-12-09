import { opendirSync } from "node:fs";
import { join } from "node:path";
import { Option, Schema } from "effect";
import { ResponseTokenCount } from "./counts.ts";
import { scanLines, writeInSlices, yieldToLoop } from "./scan.ts";
import type { UsageRow, UsageWriter } from "./writer.ts";

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

const uuid = Schema.String.check(Schema.isPattern(UUID));

const YEAR = /^\d{4}$/;

const MONTH_OR_DAY = /^\d{2}$/;

const datePath = [YEAR, MONTH_OR_DAY, MONTH_OR_DAY, UUID];

export const MUSE_INVENTORY_BATCH = 64;

function* children(root: string) {
  try {
    const dir = opendirSync(root, { bufferSize: MUSE_INVENTORY_BATCH });

    try {
      for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) yield entry;
    } finally {
      dir.closeSync();
    }
  } catch {
    return;
  }
}

async function* sessionDirectories(
  root: string,
  depth: number,
  entries: { seen: number }
): AsyncGenerator<string> {
  const match = datePath[depth];

  if (match === undefined) {
    yield root;

    return;
  }

  for (const entry of children(root)) {
    entries.seen += 1;

    if (entries.seen % MUSE_INVENTORY_BATCH === 0) await yieldToLoop();

    if (entry.isDirectory() && match.test(entry.name))
      yield* sessionDirectories(join(root, entry.name), depth + 1, entries);
  }
}

export async function* discoverMuseLogs(root: string): AsyncGenerator<string> {
  for await (const session of sessionDirectories(root, 0, { seen: 0 }))
    yield join(session, "session.jsonl");
}

const nonNegative = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const maybeCount = Schema.optional(Schema.NullOr(ResponseTokenCount));

const CompletionUsage = Schema.Struct({
  input_tokens: ResponseTokenCount,
  output_tokens: ResponseTokenCount,
  prompt_tokens: maybeCount,
  cached_tokens: maybeCount,
  cache_read_tokens: maybeCount,
  cache_write_tokens: maybeCount,
  reasoning_tokens: maybeCount,
});

const decodeCompletion = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      schema_version: Schema.Literal(1),
      payload_schema_version: Schema.Literal(1),
      payload_type: Schema.Literal("runtime.session"),
      stream: Schema.Struct({ kind: Schema.Literal("session"), id: uuid }),
      recorded_at: nonNegative,
      payload: Schema.Struct({
        kind: Schema.Literal("run"),
        source_run_record_id: uuid,
        event: Schema.Struct({
          kind: Schema.Literal("model_completed"),
          model: Schema.optional(Schema.NullOr(Schema.String)),
          usage: CompletionUsage,
        }),
      }),
    })
  )
);

const promptSize = (usage: typeof CompletionUsage.Type, cache: number) => {
  if (usage.prompt_tokens != null && usage.prompt_tokens > 0 && usage.prompt_tokens >= cache)
    return usage.prompt_tokens;

  // Legacy Anthropic usage combines reads and writes in cached_tokens; Responses reports only reads there.
  const combined =
    usage.cache_read_tokens != null &&
    (usage.cache_write_tokens ?? 0) > 0 &&
    usage.cached_tokens === cache;

  return combined || cache > usage.input_tokens ? usage.input_tokens + cache : usage.input_tokens;
};

type Entry = { readonly row: UsageRow; readonly key: string };

const parse = (line: string, native: string): Entry | undefined => {
  const record = Option.getOrUndefined(decodeCompletion(line));

  if (record === undefined || record.stream.id !== native) return undefined;
  const { model, usage } = record.payload.event;
  const output = usage.output_tokens;
  const cacheRead = usage.cache_read_tokens ?? usage.cached_tokens ?? 0;
  const cacheWrite = usage.cache_write_tokens ?? 0;
  const reasoning = usage.reasoning_tokens ?? 0;

  const cache = cacheRead + cacheWrite;
  const context = promptSize(usage, cache);

  if (context + output === 0 || reasoning > output) return undefined;

  return {
    key: `muse\u0000${record.payload.source_run_record_id}`,
    row: {
      harness: "muse",
      native,
      ts: Math.floor(record.recorded_at / 1_000),
      model: model || "unknown",
      input: context - cache,
      cacheRead,
      cacheWrite,
      cacheWrite1h: 0,
      output,
      reasoning,
      context,
      cost: null,
    },
  };
};

export const indexMuseFile = async (
  writer: UsageWriter,
  path: string,
  native: string,
  offset: number,
  size: number
) => {
  const entries: Array<Entry> = [];

  const flush = () =>
    writeInSlices(entries.splice(0), writer.transaction, ({ row, key }) => {
      writer.insertUsage(row, key);
    });

  const scanned = await scanLines(
    path,
    offset,
    size,
    {
      markers: ['"kind":"model_completed"'],
      skipOversizedLines: true,
      regularFileOnly: true,
      afterChunk: flush,
    },
    (line) => {
      const entry = parse(line, native);

      if (entry !== undefined) entries.push(entry);

      return false;
    }
  );

  return scanned.stopped ? null : scanned.offset;
};
