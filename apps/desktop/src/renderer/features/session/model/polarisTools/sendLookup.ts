/**
 * The Send a `send_request` call logged: by its id where the Harness kept the whole MCP result
 * (Codex), else by the trace the reply names last, after the response's own headers and body.
 */
import { SendLookup, TraceId } from "@polaris/protocol";
import { Option, Schema } from "effect";
import { outputText } from "./result.ts";
import type { ToolCallItem } from "./types.ts";

const Structured = Schema.Struct({
  structuredContent: Schema.Struct({ sendId: Schema.String.check(Schema.isMinLength(1)) }),
});

const decodeStructured = Schema.decodeUnknownOption(Structured);

const decodeTraceId = Schema.decodeUnknownOption(TraceId);

const TRACE = /^Trace ([0-9a-f]{32}): call trace with this id/;

export const loggedSend = (item: ToolCallItem): SendLookup | null => {
  const structured = decodeStructured(item.output);

  if (Option.isSome(structured))
    return SendLookup.cases.ById.make({ id: structured.value.structuredContent.sendId });

  const last = outputText(item).trimEnd().split("\n").at(-1) ?? "";
  const traceId = decodeTraceId(TRACE.exec(last)?.[1]);

  return Option.isNone(traceId) ? null : SendLookup.cases.ByTrace.make({ traceId: traceId.value });
};
