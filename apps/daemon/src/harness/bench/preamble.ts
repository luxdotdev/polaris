import { createHash } from "node:crypto";
import { TurnItem, type TurnId } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { polarisPreamble, sessionAttachments } from "../../constellation/skills/preamble.ts";
import type { OpenOptions } from "../HarnessDriver.ts";

export const isPreambleProbe = (prompt: string) =>
  prompt.trim().toLowerCase() === "create a test constellation";

/** Deterministic instruction-delivery probe, not a live Model comprehension evaluation. */
export const preambleProbe = Effect.fnUntraced(function* (options: OpenOptions, turnId: TurnId) {
  const text = polarisPreamble(options);
  const match = /Call (mcp__polaris(?:_\d+)?__plan) with start/.exec(text);
  const attachments = sessionAttachments(options);
  const attached = attachments.find((a) => a.tools.some((tool) => tool.name === "plan"));
  const plan = attached?.tools.find((tool) => tool.name === "plan");

  if (match === null || plan === undefined)
    return TurnItem.cases.AssistantMessage.make({
      id: `${turnId}-preamble`,
      text: "No start tool was supplied by the Polaris instructions.",
    });

  const input = { start: { name: "Test constellation" }, operations: [] };
  const result = yield* Effect.promise(() => plan.call(input));

  return TurnItem.cases.ToolCall.make({
    id: `${turnId}-preamble`,
    name: match[1]!,
    input,
    output: { content: result.content, isError: result.isError ?? false },
    status: result.isError === true ? "failed" : "completed",
  });
});

const ToolInput = Schema.fromJsonString(Schema.JsonObject);

const TOOL_PROBE = /^polaris tool (\S+) (\{.*\})$/s;

/** `polaris tool <name> <json>`: calls one attached Polaris tool, for served-Daemon tests. */
export const isToolProbe = (prompt: string) => TOOL_PROBE.test(prompt.trim());

export const toolProbe = Effect.fnUntraced(function* (
  options: OpenOptions,
  turnId: TurnId,
  prompt: string
) {
  const [, name = "", json = "{}"] = TOOL_PROBE.exec(prompt.trim()) ?? [];
  const input = Schema.decodeUnknownSync(ToolInput)(json);

  const tools = yield* Effect.promise(() =>
    Promise.all(
      sessionAttachments(options).map((attachment) =>
        Promise.resolve(attachment.listTools?.() ?? attachment.tools)
      )
    )
  );

  const tool = tools.flat().find((candidate) => candidate.name === name);

  if (tool === undefined)
    return TurnItem.cases.AssistantMessage.make({
      id: `${turnId}-tool`,
      text: `No Polaris tool named ${name}.`,
    });

  const result = yield* Effect.promise(() => tool.call(input));

  return TurnItem.cases.ToolCall.make({
    id: `${turnId}-tool`,
    name,
    input,
    output: { content: result.content, isError: result.isError ?? false },
    status: result.isError === true ? "failed" : "completed",
  });
});

const isStartupBriefProbe = (prompt: string) => prompt === "report test startup brief digest";

export const isHarnessProbe = (prompt: string) =>
  isPreambleProbe(prompt) || isToolProbe(prompt) || isStartupBriefProbe(prompt);

/** Check the exact private brief at the scripted Harness boundary without echoing it. */
export const harnessProbe = (options: OpenOptions, turnId: TurnId, prompt: string) => {
  if (isToolProbe(prompt)) return toolProbe(options, turnId, prompt);

  if (!isStartupBriefProbe(prompt)) return preambleProbe(options, turnId);
  const brief = options.sharedMemoryBrief;
  const digest = brief === undefined ? "none" : createHash("sha256").update(brief).digest("hex");

  return Effect.succeed(
    TurnItem.cases.AssistantMessage.make({
      id: `${turnId}-startup-brief`,
      text: `Startup brief digest: ${digest}`,
    })
  );
};
