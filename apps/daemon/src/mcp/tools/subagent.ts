import { CommandId, HarnessKind, type ConstellationFinding } from "@polaris/protocol";
import { Effect, Option, Predicate, Schema } from "effect";
import type { SubagentSessions } from "../../subagents/spawn/index.ts";
import { unconfirmedStop, userStop } from "../../subagents/stopNotice.ts";
import { inputDecodeOptions } from "../inputIssues.ts";
import { CallCommandId, RequestId } from "./idempotency.ts";
import { sessionTool, text } from "./session.ts";
import {
  findingLines,
  findingsResult,
  flatJsonSchema,
  jsonSchema,
  rejection,
  type BoundTool,
  type ToolCaller,
} from "./shared.ts";

export const SUBAGENT_DESCRIPTION =
  "Get help inside this Turn: start one or more Polaris Subagents on this Host, or send or stop one by name. Pass exactly one of start, send or stop. Give each start entry a model and a self-contained prompt; the Host picks the Harness unless you override it, and never reroutes. Start returns their names. By default reports arrive in a new Turn after this one ends; background: false waits up to 45 minutes, then hands off any still running. Subagents share your checkout unless you ask for a worktree, have no looser permissions and cannot spawn Polaris Subagents. Use a Constellation for planned multi-part work, or session_control for an independent session the user will carry on.";

export { SUBAGENT_FOREGROUND_LIMIT_MS } from "../../subagents/delivery/limits.ts";

const WorkText = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(32_000));

const Selection = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(200));

const Name = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/));

export const SubagentStartEntry = Schema.Struct({
  prompt: WorkText.annotate({
    description: "The complete task for a fresh Agent Session (1–32,000 characters).",
  }),
  model: Selection.annotate({
    description:
      "The model name or id (1–200 characters). An id can end in -low, -medium, -high or -xhigh if the model supports that effort and effort is omitted.",
  }),
  daybreak: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Use Daybreak on a supported Codex model (default off). The model name daybreak selects gpt-6-sol with Daybreak on.",
    })
  ),
  effort: Schema.optionalKey(
    Selection.annotate({
      description:
        "Reasoning effort the model supports (1–200 characters); defaults to the model's own.",
    })
  ),
  harness: Schema.optionalKey(
    HarnessKind.check(Schema.isMaxLength(200)).annotate({
      description:
        "Harness id to use instead of the Host's preference for this model (at most 200 characters).",
    })
  ),
  name: Schema.optionalKey(
    Name.annotate({
      description:
        "A name unique under this parent, 1–64 letters, digits, hyphens or underscores, starting with a letter or digit. Defaults to a model-based name such as neon or neon-2.",
    })
  ),
  worktree: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Use a new Worktree for this Subagent. Default false: use the parent's checkout.",
    })
  ),
});

const requestId = Schema.optionalKey(RequestId);

const To = Name.annotate({
  description: "The Subagent's name from start, not an Agent Session id.",
});

const Start = Schema.Struct({
  start: Schema.NonEmptyArray(SubagentStartEntry).check(Schema.isMaxLength(16)).annotate({
    description: "Start 1–16 Polaris Subagents in parallel.",
  }),
  background: Schema.Boolean.annotate({
    description:
      "Default true: return names now. False waits up to 45 minutes for reports, then hands off any still running.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  requestId,
});

const Send = Schema.Struct({
  send: Schema.Struct({
    to: To,
    message: WorkText.annotate({ description: "What to tell the Subagent (1–32,000 characters)." }),
  }).annotate({ description: "Send a message to a working or finished Subagent." }),
  requestId,
});

const Stop = Schema.Struct({
  stop: Schema.Struct({ to: To }).annotate({ description: "Stop a Subagent's current work." }),
  requestId,
});

const alternatives = [Start, Send, Stop] as const;

export const SubagentInput = Schema.Union(alternatives);

export type SubagentInput = typeof SubagentInput.Type;

export const isForegroundStart = (args: typeof Schema.Json.Type) => {
  const input = Schema.decodeUnknownOption(SubagentInput)(args, inputDecodeOptions);

  return Option.isSome(input) && "start" in input.value && input.value.background === false;
};

const notImplemented = rejection(
  "E-SUBAGENT-NOT-IMPLEMENTED",
  "The Polaris Subagent tool is not implemented yet.",
  "Continue this Turn without a Polaris Subagent."
);

const sdkInputSchema = flatJsonSchema(alternatives);

const startedLine = (started: ReadonlyArray<{ readonly name: string }>) =>
  `Started: ${started.map(({ name }) => name).join(", ")}.`;

export const foregroundResponseOverhead = (
  started: ReadonlyArray<{ readonly name: string }>,
  findings: ReadonlyArray<ConstellationFinding>
) =>
  findings.length === 0
    ? 0
    : [startedLine(started), ...findingLines(findings)].reduce(
        (sum, line) => sum + line.length + 1,
        0
      );

const startedResult = ({
  started,
  findings,
  foreground,
}: Exclude<Effect.Success<ReturnType<SubagentSessions>>, string>) => {
  if (started.length === 0) return findingsResult(findings);
  const line = startedLine(started);
  const background = "Reports will arrive after this Turn ends. Use subagent send or stop by name.";
  const lines: string[] = [];

  const pending = started.flatMap(({ name, stopPending }) => (stopPending === true ? [name] : []));

  const notice =
    pending.length > 0 ? `${unconfirmedStop(pending.join(", "))} ${userStop}` : undefined;

  if (foreground === null) lines.push(line, notice ?? background);
  else {
    if (findings.length > 0) lines.push(line);
    lines.push(foreground);
  }

  const result = { isError: findings.length > 0, ...text([...lines, ...findingLines(findings)]) };

  // Harnesses that prefer structured results must see the exact text reserved for the receipt.
  if (foreground !== null) return result;
  const structuredContent = { started, findings };

  return {
    ...result,
    structuredContent: notice === undefined ? structuredContent : { ...structuredContent, notice },
  };
};

export const subagentTool = (caller: ToolCaller, run: SubagentSessions | undefined): BoundTool => ({
  ...sessionTool(
    "subagent",
    SUBAGENT_DESCRIPTION,
    SubagentInput,
    Effect.fnUntraced(function* (input, meta) {
      if (run === undefined) return yield* notImplemented;
      const id = (yield* CallCommandId) ?? CommandId.make(crypto.randomUUID());
      const outcome = yield* run(caller.sessionId, input, id, meta);

      return Predicate.isString(outcome) ? text([outcome]) : startedResult(outcome);
    }),
    {
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      mutates: caller,
    }
  ),
  inputSchema: { ...sdkInputSchema, ...jsonSchema(SubagentInput) },
  sdkInputSchema,
});
