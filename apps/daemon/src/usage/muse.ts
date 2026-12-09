import { readdirSync } from "node:fs";
import { join } from "node:path";
import { Option, Schema } from "effect";
import { ResponseTokenCount } from "./counts.ts";
import { scanLines, writeInSlices } from "./scan.ts";
import type { UsageRow, UsageWriter } from "./writer.ts";

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

const uuid = Schema.String.check(Schema.isPattern(UUID));

const directories = (root: string, name: RegExp) => {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && name.test(entry.name))
      .map((entry) => join(root, entry.name));
  } catch {
    return [];
  }
};

export const discoverMuseLogs = (root: string) =>
  directories(root, /^\d{4}$/)
    .flatMap((year) => directories(year, /^\d{2}$/))
    .flatMap((month) => directories(month, /^\d{2}$/))
    .flatMap((day) => directories(day, UUID))
    .map((session) => join(session, "session.jsonl"));

const nonNegative = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const maybeCount = Schema.optional(Schema.NullOr(ResponseTokenCount));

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
          usage: Schema.Struct({
            input_tokens: ResponseTokenCount,
            output_tokens: ResponseTokenCount,
            cached_tokens: maybeCount,
            cache_read_tokens: maybeCount,
            cache_write_tokens: maybeCount,
            reasoning_tokens: maybeCount,
          }),
        }),
      }),
    })
  )
);

type Entry = { readonly row: UsageRow; readonly key: string };

const parse = (line: string, native: string): Entry | undefined => {
  const record = Option.getOrUndefined(decodeCompletion(line));

  if (record === undefined || record.stream.id !== native) return undefined;
  const { model, usage } = record.payload.event;
  const context = usage.input_tokens;
  const output = usage.output_tokens;
  const cacheRead = usage.cache_read_tokens ?? usage.cached_tokens ?? 0;
  const cacheWrite = usage.cache_write_tokens ?? 0;
  const reasoning = usage.reasoning_tokens ?? 0;

  if (context + output === 0 || cacheRead + cacheWrite > context || reasoning > output)
    return undefined;

  return {
    key: `muse\u0000${record.payload.source_run_record_id}`,
    row: {
      harness: "muse",
      native,
      ts: Math.floor(record.recorded_at / 1_000),
      model: model || "unknown",
      input: context - cacheRead - cacheWrite,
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
