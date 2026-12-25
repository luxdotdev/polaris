import { Option, Schema } from "effect";
import type { ToolCallFields } from "./protocol.ts";

const byteCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const Result = Schema.Struct({
  kind: Schema.Literal("command"),
  command: Schema.NonEmptyString,
  cwd: Schema.String,
  exit_code: Schema.NullOr(Schema.Int),
  signal: Schema.NullOr(Schema.String),
  timed_out: Schema.Boolean,
  stdout_bytes: byteCount,
  stderr_bytes: byteCount,
  truncated: Schema.Boolean,
  output_file: Schema.NullOr(Schema.String),
});

const decodeResult = Schema.decodeUnknownOption(Result);

const decodeAction = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ action: Schema.Literal("run") }),
    Schema.Struct({ action: Schema.Literal("interact"), session_id: Schema.NonEmptyString }),
  ])
);

const decodeCommand = Schema.decodeUnknownOption(Schema.Struct({ command: Schema.NonEmptyString }));

/** The command a result names, even one whose other fields don't decode. */
export const fxResultCommand = (fields: ToolCallFields): string | null =>
  Option.match(decodeCommand(fields.command_result), {
    onNone: () => null,
    onSome: ({ command }) => command,
  });

/**
 * Whether a shell call that ended leaves its process unfinished: a background launch or a wait
 * completes with no `command_result`. A failed call, or a result Polaris can't read, is finished
 * without evidence, so it shadows an earlier pass (ADR 0011).
 */
export const fxStillRuns = (fields: ToolCallFields) =>
  fields.status !== "failed" && fields.command_result === undefined;

export type FxCommandResult = typeof Result.Type;

export type FxCommandOutput = (result: FxCommandResult) => string | null;

/** Whether a shell call waits for a process an earlier one launched: its input names no directory. */
export const fxCollects = (fields: ToolCallFields) =>
  Option.exists(decodeAction(fields.rawInput), ({ action }) => action === "interact");

/** fx reports the original command on the shell call that collects the process's result. */
export const fxCommandResult = (fields: ToolCallFields) => {
  if (fields.name !== "shell") return null;
  const action = Option.getOrNull(decodeAction(fields.rawInput));
  const result = Option.getOrNull(decodeResult(fields.command_result));

  if (action === null || result === null) return null;

  return { result, backgroundTaskId: action.action === "interact" ? action.session_id : null };
};
