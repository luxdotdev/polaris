/** The Claude driver's start lines after `query()`: ready on Claude Code's init, or why it exited first. */
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { Effect } from "effect";
import { HarnessError } from "../HarnessDriver.ts";
import { logStart } from "../startLog.ts";
import type { QueryFn } from "./ClaudeDriver.ts";
import { withoutShadowedWarning } from "./sdkWarnings.ts";
import { type SdkRequestTiming, timeSdkServers } from "./sdkServerTiming.ts";

/** What the start log reads of an SDK message. */
interface StartMessage {
  readonly type: string;
  readonly subtype?: string;
  readonly claude_code_version?: string;
}

/** After init, an in-process MCP request is logged only when it took at least this long. */
export const SLOW_SDK_REQUEST_MS = 250;

export const claudeStartLog = (
  sessionId: string,
  run: (log: Effect.Effect<void>) => void,
  now: () => number = () => performance.now()
) => {
  let settled = false;
  let startedAt = now();
  const elapsed = () => now() - startedAt;

  /** Every request before init (Claude Code waits on them), and slow ones after. */
  const onSdkRequest = (timing: SdkRequestTiming) => {
    if (settled && timing.answeredMs < SLOW_SDK_REQUEST_MS) return;
    const asked = Math.round(timing.askedMs);
    const answered = Math.round(timing.answeredMs);
    const line = `MCP ${timing.server} ${timing.method} asked at ${asked} ms, answered in ${answered} ms`;
    run(logStart(sessionId, line));
  };

  return {
    /** Times `servers`' requests from now, the query's start (ENG-1336). */
    timeSdkServers: (servers: Options["mcpServers"]) => {
      startedAt = now();
      timeSdkServers(servers, elapsed, onSdkRequest);
    },
    onMessage: (message: StartMessage) => {
      if (settled || message.type !== "system" || message.subtype !== "init") return;
      settled = true;
      const version = message.claude_code_version;
      const ready = version ? `Claude Code ${version} ready` : "Claude Code ready";
      run(logStart(sessionId, `${ready} in ${Math.round(elapsed())} ms`));
    },
    onExit: (error: string | null) => {
      if (!settled && error !== null)
        run(logStart(sessionId, `Claude Code exited before it was ready: ${error}`));
      settled = true;
    },
    onSdkRequest,
  };
};

/** Starts the query; the SDK's expected shadowed-`canUseTool` warning becomes one debug line. */
export const startQuery = Effect.fnUntraced(function* (
  query: QueryFn,
  params: Parameters<QueryFn>[0],
  sessionId: string,
  log: ReturnType<typeof claudeStartLog>
) {
  log.timeSdkServers(params.options?.mcpServers);

  const started = yield* Effect.try({
    try: () => withoutShadowedWarning(() => query(params)),
    catch: (cause) =>
      new HarnessError({ harness: "claude", message: "Could not start Claude Code", cause }),
  });

  if (started.shadowed !== null)
    yield* Effect.logDebug(`session ${sessionId}: ${started.shadowed}`);
  yield* logStart(sessionId, "Claude Code started; waiting for it to be ready");

  return started.value;
});
