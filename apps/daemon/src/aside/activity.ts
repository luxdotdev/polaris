/** One line per item of a Turn, for an Aside's history: what the agent said and did. */
import type { TurnItem } from "@polaris/protocol";
import { Match, Option, Schema } from "effect";
import { clip, oneLine } from "./builder.ts";

/** Characters of a key argument or a result's first line, at most. */
const DETAIL_LIMIT = 160;

/** Characters of one assistant message an Aside reads, at most: a reply runs longer than a prompt. */
export const MESSAGE_LIMIT = 8_000;

/** Input fields that say what a Tool Call acts on, most telling first. */
const KEY_ARGUMENTS = [
  "command",
  "cmd",
  "file_path",
  "filePath",
  "path",
  "pattern",
  "query",
  "url",
  "uri",
  "description",
  "prompt",
  "name",
] as const;

const decodeFields = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown));

const isString = Schema.is(Schema.String);

const firstLine = (text: string): string =>
  oneLine(text.split("\n").find((line) => line.trim() !== "") ?? "", DETAIL_LIMIT);

type ToolCall = Extract<TurnItem, { _tag: "ToolCall" }>;

/** The argument a reader needs to know what the call did: a known field, else the first string. */
const keyArgument = ({ input }: ToolCall): string | null => {
  if (isString(input)) return oneLine(input, DETAIL_LIMIT) || null;
  const fields = Option.getOrNull(decodeFields(input));

  if (fields === null) return null;
  const known = KEY_ARGUMENTS.map((key) => fields[key]).find(isString);
  const value = known ?? Object.values(fields).find(isString);

  return value === undefined ? null : oneLine(value, DETAIL_LIMIT) || null;
};

const RESULT_FIELDS = ["content", "text", "output", "stdout", "result"] as const;

/** The call's result cut to its first line. */
const resultLine = ({ output }: ToolCall): string | null => {
  if (output === null || output === undefined) return null;

  if (isString(output)) return firstLine(output) || null;
  const fields = Option.getOrNull(decodeFields(output));
  const known = fields === null ? undefined : RESULT_FIELDS.map((k) => fields[k]).find(isString);

  return firstLine(known ?? JSON.stringify(output) ?? "") || null;
};

type Status = "running" | "completed" | "failed" | "declined";

const outcome = (status: Status, result: string | null): string =>
  Match.value(status).pipe(
    Match.when("running", () => " (running)"),
    Match.when("declined", () => " (declined)"),
    Match.when("failed", () => ` → failed${result === null ? "" : `: ${result}`}`),
    Match.when("completed", () => (result === null ? "" : ` → ${result}`)),
    Match.exhaustive
  );

const toolLine = (item: ToolCall): string => {
  const name = item.mcp == null ? item.name : `${item.mcp.server}.${item.mcp.tool}`;
  const what = item.title == null ? keyArgument(item) : oneLine(item.title, DETAIL_LIMIT);

  return `- Tool ${name}${what === null ? "" : `: ${what}`}${outcome(item.status, resultLine(item))}`;
};

const commandLine = (item: Extract<TurnItem, { _tag: "CommandExecution" }>): string => {
  const exit = item.exitCode === null || item.exitCode === 0 ? "" : ` (exit ${item.exitCode})`;

  return `- Ran \`${oneLine(item.command, DETAIL_LIMIT)}\`${exit}${outcome(item.status, firstLine(item.output) || null)}`;
};

const planLine = (item: Extract<TurnItem, { _tag: "Plan" }>): string => {
  const done = item.steps.filter((step) => step.status === "completed").length;
  const now = item.steps.find((step) => step.status === "in-progress");

  return `- Plan: ${done}/${item.steps.length} steps done${now === undefined ? "" : `; now: ${oneLine(now.text, DETAIL_LIMIT)}`}`;
};

/** Paths an edit names before the rest are counted. */
const EDITED_PATHS = 5;

const editedPaths = (item: Extract<TurnItem, { _tag: "FileChange" }>): string => {
  const paths = item.changes.slice(0, EDITED_PATHS).map((c) => oneLine(c.path, DETAIL_LIMIT));
  const more = item.changes.length - paths.length;

  return `${paths.join(", ")}${more > 0 ? ` (+${more} more)` : ""}`;
};

/** The item's line, or null for one an Aside doesn't need (reasoning, an empty message). */
export const activityLine = (item: TurnItem): string | null =>
  Match.value(item).pipe(
    Match.tagsExhaustive({
      AssistantMessage: (message) =>
        message.text.trim() === "" ? null : `Assistant: ${clip(message.text, MESSAGE_LIMIT)}`,
      UserMessage: (message) => `User (while it worked): ${clip(message.text)}`,
      Reasoning: () => null,
      CommandExecution: commandLine,
      FileChange: (change) => `- Edited ${editedPaths(change)}${outcome(change.status, null)}`,
      ToolCall: toolLine,
      Plan: planLine,
      Error: (error) => `- Error: ${oneLine(error.message, DETAIL_LIMIT)}`,
    })
  );
