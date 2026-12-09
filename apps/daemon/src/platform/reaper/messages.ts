import * as Schema from "effect/Schema";

export const STOP_PROCESS = "polaris-process-stop";

const ProcessEnv = Schema.Struct({ env: Schema.Record(Schema.String, Schema.String) });

export const decodeControl = Schema.decodeUnknownOption(
  Schema.Union([Schema.Literal(STOP_PROCESS), ProcessEnv])
);

export const startMessage = (env: Readonly<Record<string, string | undefined>>) => ({ env });
