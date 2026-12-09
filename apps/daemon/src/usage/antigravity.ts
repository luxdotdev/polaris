import { Option, Schema } from "effect";
import { scanLines, writeInSlices } from "./scan.ts";
import type { UsageRow, UsageWriter } from "./writer.ts";

const count = Schema.optional(Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))));

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literal("PLANNER_RESPONSE"),
      step_index: Schema.Int,
      created_at: Schema.String,
      model: Schema.NonEmptyString,
      input_tokens: count,
      cache_read_tokens: count,
      cache_write_tokens: count,
      output_tokens: count,
      thought_tokens: count,
      thinking_tokens: count,
      reasoning_tokens: count,
    })
  )
);

type Entry = { readonly row: UsageRow; readonly key: string };

const parse = (line: string, native: string): Entry | undefined => {
  const record = Option.getOrUndefined(decode(line));

  if (record === undefined) return undefined;
  const ts = Date.parse(record.created_at);
  const input = record.input_tokens ?? 0;
  const cacheRead = record.cache_read_tokens ?? 0;
  const cacheWrite = record.cache_write_tokens ?? 0;
  const output = record.output_tokens ?? 0;

  if (!Number.isFinite(ts) || input + cacheRead + output === 0) return undefined;

  return {
    key: `antigravity\u0000${native}\u0000${record.step_index}`,
    row: {
      harness: "antigravity",
      native,
      ts,
      model: record.model,
      input,
      cacheRead,
      cacheWrite,
      cacheWrite1h: 0,
      output,
      reasoning: record.thought_tokens ?? record.thinking_tokens ?? record.reasoning_tokens ?? 0,
      context: input + cacheRead + cacheWrite,
      cost: null,
    },
  };
};

export const indexAntigravityFile = async (
  writer: UsageWriter,
  path: string,
  native: string,
  from: number,
  size: number
) => {
  const entries: Array<Entry> = [];

  const { offset } = await scanLines(
    path,
    from,
    size,
    { markers: ['"PLANNER_RESPONSE"'] },
    (line) => {
      const entry = parse(line, native);

      if (entry !== undefined) entries.push(entry);

      return false;
    }
  );

  await writeInSlices(entries, writer.transaction, ({ row, key }) => writer.insertUsage(row, key));

  return offset;
};
