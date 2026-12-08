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

export type FxCommandResult = typeof Result.Type;

export type FxCommandOutput = (result: FxCommandResult) => string | null;

/** fx reports the original command on the shell call that collects the process's result. */
export const fxCommandResult = (fields: ToolCallFields) => {
  if (fields.name !== "shell") return null;
  const action = Option.getOrNull(decodeAction(fields.rawInput));
  const result = Option.getOrNull(decodeResult(fields.command_result));

  if (action === null || result === null) return null;

  return { result, backgroundTaskId: action.action === "interact" ? action.session_id : null };
};
