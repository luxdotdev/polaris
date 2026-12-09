import * as Schema from "effect/Schema";

export const STOP_PROCESS = "polaris-process-stop";

const ProcessStart = Schema.Struct({
  env: Schema.Record(Schema.String, Schema.String),
  windowsVerbatimArguments: Schema.optionalKey(Schema.Boolean),
});

export type ProcessStart = typeof ProcessStart.Type;

export const decodeControl = Schema.decodeUnknownOption(
  Schema.Union([Schema.Literal(STOP_PROCESS), ProcessStart])
);

export const startMessage = (
  env: Readonly<Record<string, string | undefined>>,
  windowsVerbatimArguments?: boolean
) => (windowsVerbatimArguments === undefined ? { env } : { env, windowsVerbatimArguments });
