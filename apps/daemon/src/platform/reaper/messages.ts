import * as Schema from "effect/Schema";

export const STOP_PROCESS = "polaris-process-stop";

export const PROCESS_STARTED = "polaris-process-started\n";

const ProcessStart = Schema.Struct({
  env: Schema.Record(Schema.String, Schema.String),
  windowsVerbatimArguments: Schema.optionalKey(Schema.Boolean),
  reportLaunch: Schema.optionalKey(Schema.Boolean),
});

export type ProcessStart = typeof ProcessStart.Type;

export const decodeControl = Schema.decodeUnknownOption(
  Schema.Union([Schema.Literal(STOP_PROCESS), ProcessStart])
);

interface StartMessage {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly windowsVerbatimArguments?: boolean | undefined;
  readonly reportLaunch?: boolean | undefined;
}

export const startMessage = (
  env: StartMessage["env"],
  windowsVerbatimArguments?: boolean,
  reportLaunch?: boolean
): StartMessage => ({ env, windowsVerbatimArguments, reportLaunch });
