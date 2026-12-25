import * as Schema from "effect/Schema";

export const STOP_PROCESS = "polaris-process-stop";

export const PROCESS_STARTED = "polaris-process-started\n";

/** Names the invocation in the command's environment, so its orphans can be found on Linux. */
export const OWNER_VARIABLE = "POLARIS_PROCESS_OWNER";

export const INVALID_GENERATOR_CWD = "Invalid generator cwd";

const ProcessStart = Schema.Struct({
  env: Schema.Record(Schema.String, Schema.String),
  windowsVerbatimArguments: Schema.optionalKey(Schema.Boolean),
  reportLaunch: Schema.optionalKey(Schema.Boolean),
  expectedCanonicalCwd: Schema.optionalKey(Schema.String),
});

export type ProcessStart = typeof ProcessStart.Type;

export const decodeControl = Schema.decodeUnknownOption(
  Schema.Union([Schema.Literal(STOP_PROCESS), ProcessStart])
);

interface StartMessage {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly windowsVerbatimArguments?: boolean | undefined;
  readonly reportLaunch?: boolean | undefined;
  readonly expectedCanonicalCwd?: string | undefined;
}

export const startMessage = (
  env: StartMessage["env"],
  windowsVerbatimArguments?: boolean,
  reportLaunch?: boolean,
  expectedCanonicalCwd?: string
): StartMessage => ({ env, windowsVerbatimArguments, reportLaunch, expectedCanonicalCwd });
