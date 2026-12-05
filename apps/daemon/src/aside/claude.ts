/**
 * An Aside's answer from Claude Code (ADR 0125): one print-mode request with every tool off,
 * no MCP servers, no hooks, no settings and no saved session, streaming its text.
 */
import { Effect, Option, Schema, Stream, type Scope } from "effect";
import { HarnessError } from "../harness/HarnessDriver.ts";
import { launchArgv } from "../platform/cmdShim.ts";
import { childEnv } from "../service/childEnv.ts";
import { ownedChild } from "./process.ts";
import type { AsideJob } from "./runner.ts";

const Event = Schema.Struct({
  type: Schema.String,
  event: Schema.optionalKey(
    Schema.Struct({
      delta: Schema.optionalKey(Schema.Struct({ text: Schema.optionalKey(Schema.String) })),
    })
  ),
  result: Schema.optionalKey(Schema.String),
  is_error: Schema.optionalKey(Schema.Boolean),
  subtype: Schema.optionalKey(Schema.String),
});

const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(Event));

export const claudeAsideArgs = (job: Omit<AsideJob, "prompt">): string[] => [
  "-p",
  "--output-format",
  "stream-json",
  "--verbose",
  "--include-partial-messages",
  "--system-prompt",
  job.instructions,
  "--tools",
  "",
  "--permission-mode",
  "dontAsk",
  "--permission-prompts",
  "none",
  "--no-session-persistence",
  "--disable-slash-commands",
  "--restricted",
  "--strict-mcp-config",
  "--mcp-config",
  '{"mcpServers":{}}',
  "--settings",
  '{"disableAllHooks":true}',
  "--setting-sources",
  "",
  "--no-chrome",
  ...(job.model === null ? [] : ["--model", job.model]),
  ...(job.effort === null ? [] : ["--effort", job.effort]),
];

type Env = Readonly<Record<string, string | undefined>>;

/** The child's environment: no CLAUDE.md of any scope and no auto-memory, whatever the flags leave. */
export const claudeAsideEnv = (source: Env = process.env) => ({
  ...childEnv(source),
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
});

const failure = (message: string) => new HarnessError({ harness: "claude", message });

/** One print-mode request; closing the scope ends its process group and reaps it. */
export const claudeAside = Effect.fn("aside.claude")(function* (
  binary: string,
  job: AsideJob,
  cwd: string,
  progress: (text: string) => Effect.Effect<void>,
  alive: Effect.Effect<void> = Effect.void
): Effect.fn.Return<string, HarnessError, Scope.Scope> {
  const proc = yield* ownedChild(launchArgv(binary, claudeAsideArgs(job)), {
    cwd,
    env: claudeAsideEnv(),
    harness: "claude",
  });

  yield* Effect.tryPromise({
    try: async () => {
      await proc.stdin.write(job.prompt);
      await proc.stdin.end();
    },
    catch: () => failure("Claude Code closed the input stream"),
  });
  let streamed = "";
  let answer: string | null = null;

  yield* Stream.fromReadableStream({
    evaluate: () => proc.stdout,
    onError: () => failure("Claude Code disconnected"),
  }).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) =>
      Effect.gen(function* () {
        const event = Option.getOrUndefined(decodeEvent(line));

        // Thinking and bookkeeping lines carry no answer text, but the process is at work.
        yield* alive;

        if (event === undefined) return;
        const text = event.event?.delta?.text;

        if (event.type === "stream_event" && text) {
          streamed += text;
          yield* progress(text);
        }

        if (event.type !== "result") return;

        if (event.is_error || event.subtype !== "success")
          return yield* failure("Claude Code did not complete the answer");

        answer = event.result ?? streamed;
      })
    )
  );
  const code = yield* Effect.promise(() => proc.exited);

  if (code !== 0 || answer === null) return yield* failure("Claude Code exited before answering");

  return answer;
});
