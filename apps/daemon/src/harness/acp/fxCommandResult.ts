import { Option, Schema } from "effect";
import type { ToolCallFields } from "./protocol.ts";

const decode = Schema.decodeUnknownOption(
  Schema.Struct({
    kind: Schema.Literal("command"),
    command: Schema.NonEmptyString,
    cwd: Schema.String,
    exit_code: Schema.NullOr(Schema.Int),
    signal: Schema.NullOr(Schema.String),
    timed_out: Schema.Boolean,
  })
);

/** fx reports the original command on the shell call that collects the process's result. */
export const fxCommandResult = (fields: ToolCallFields) =>
  fields.name === "shell" ? Option.getOrNull(decode(fields.command_result)) : null;
