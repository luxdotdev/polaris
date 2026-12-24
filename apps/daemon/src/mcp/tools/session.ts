/** Tools over Agent Sessions rather than the graph: `read_worker` and `wait_for_command`. */
import { ConstellationRejected, type SessionId } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import type { McpBinding } from "../binding.ts";
import { sessionBinding } from "../binding.ts";
import { inputDecodeOptions } from "../inputIssues.ts";
import {
  type Finished,
  HistoryOutcome,
  NotifyOutcome,
  WaitOutcome,
  type SessionTools,
} from "../sessions/index.ts";
import { CallCommandId, CallIdempotency, splitRequestId, type Idempotency } from "./idempotency.ts";
import type { resolvers } from "./resolve.ts";
import {
  errorResult,
  inputRejection,
  requestIdRejection,
  jsonSchema,
  rejection,
  withRequestId,
  READ_ONLY,
  type BoundTool,
  type ToolAnnotations,
  type ToolCaller,
  type McpCallMeta,
  type McpToolResult,
  type ConstellationCommands,
} from "./shared.ts";

/** Under Codex's default 60s MCP tool timeout, so a wait never reads as a failed call. */
export const WAIT_LIMIT_SECONDS = 50;

const DEFAULT_WAIT_SECONDS = 45;

export const text = (lines: ReadonlyArray<string>) => ({
  content: [{ type: "text" as const, text: lines.join("\n") }],
});

export interface SessionToolOptions {
  /** MCP annotations; every tool that only reads takes `READ_ONLY`. */
  readonly annotations?: ToolAnnotations;
  /**
   * It acts: it takes a `requestId`, and `run` reads the call's id from `CallCommandId`, the
   * same for a retry of the same input (see `idempotency.ts`).
   */
  readonly mutates?: ToolCaller;
}

/** Decodes `input` and runs it, the call's id provided when the tool acts. */
const keyedRun = <S extends Schema.Decoder<unknown>>(
  name: string,
  schema: S,
  mutates: ToolCaller | undefined,
  input: typeof Schema.Json.Type,
  run: (decoded: S["Type"]) => Effect.Effect<McpToolResult, ConstellationRejected>
) => {
  const decoded = (rest: typeof Schema.Json.Type) =>
    Schema.decodeUnknownEffect(schema)(rest, inputDecodeOptions).pipe(
      Effect.mapError((error) => inputRejection(name, error, rest))
    );

  if (mutates === undefined) return Effect.flatMap(decoded(input), run);

  return splitRequestId(input).pipe(
    Effect.mapError((error) => requestIdRejection(name, error, input)),
    Effect.flatMap(({ requestId, rest }) =>
      decoded(rest).pipe(
        Effect.flatMap((value) => {
          const call = mutates.ids.begin(mutates.sessionId, name, requestId, rest);

          return run(value).pipe(
            Effect.provideService(CallCommandId, call.id),
            Effect.provideService(CallIdempotency, mutates.ids),
            Effect.tapError(() => Effect.sync(call.rejected))
          );
        })
      )
    )
  );
};

export const sessionTool = <S extends Schema.Decoder<unknown>>(
  name: string,
  description: string,
  schema: S,
  /** `raw` is the call's arguments as the Harness sent them, `requestId` included. */
  run: (
    input: S["Type"],
    meta: McpCallMeta,
    raw: typeof Schema.Json.Type
  ) => Effect.Effect<McpToolResult, ConstellationRejected>,
  options: SessionToolOptions = {}
): BoundTool => {
  const tool: BoundTool = {
    name,
    description,
    inputSchema:
      options.mutates === undefined ? jsonSchema(schema) : withRequestId(jsonSchema(schema)),
    call: (input, signal, meta = {}) =>
      Effect.runPromise(
        keyedRun(name, schema, options.mutates, input, (decoded) => run(decoded, meta, input)).pipe(
          Effect.catchTag("ConstellationRejected", (error) => Effect.succeed(errorResult(error)))
        ),
        signal === undefined ? undefined : { signal }
      ),
  };

  return options.annotations === undefined ? tool : { ...tool, annotations: options.annotations };
};

/** The answer for a session `transcriptHold` keeps from the caller (read_history, V-403, V-408). */
export const withheld = (reference: string, review: string) =>
  rejection(
    "E-SWEEP-INDEPENDENT",
    `"${reference}" is not yours to read while ${review}'s paired Sweeps run: no agent reads a pair's Turns before they settle`,
    `Read its state with sessions, or status as Lead; its Turns open when ${review} settles.`
  );

const notHere = rejection(
  "E-NOT-HERE",
  "This worker's Turns aren't available to this agent session on this Host",
  "Read an available worker or ask the user to open its session in the Desktop App."
);

/** Lead-only: cross-session reading stays with the Lead (owner decision on K1). */
export const readWorkerTool = (
  binding: McpBinding,
  commands: ConstellationCommands,
  resolve: ReturnType<typeof resolvers>,
  sessions: SessionTools
) =>
  sessionTool(
    "read_worker",
    "Read a worker's recent Turns as text: its prompts, replies, commands with their output tails, and file changes. Name it by short Task id or worker session name. turns is how many (default 2, at most 10); since starts from that Turn number to page back. Turns are numbered as the user sees them: one the Harness started by itself is (continued) and comes with the Turn before it. A paired Sweep's Turns stay closed until its review settles; status shows its state.",
    Schema.Struct({
      task: Schema.NonEmptyString.annotate({
        description: "The worker's short Task id (A1) or its session name.",
      }),
      turns: Schema.optionalKey(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 })).annotate({
          description: "How many Turns to read: 1 to 10, default 2.",
        })
      ),
      since: Schema.optionalKey(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
          description: "The Turn number to start from, to page back; default the latest Turns.",
        })
      ),
    }),
    Effect.fnUntraced(function* (input) {
      const attemptId = yield* resolve.attempt(input.task);

      const current = yield* commands.status(
        sessionBinding(binding),
        binding.constellationId,
        true
      );

      const attempt = current.constellation?.attempts.find((a) => a.id === attemptId);

      if (attempt === undefined) return yield* notHere;

      const transcript = yield* sessions
        .transcript(binding.sessionId, attempt.sessionId, {
          turns: input.turns ?? 2,
          since: input.since ?? null,
        })
        .pipe(
          Effect.mapError(() =>
            rejection("E-READ", "The worker's Turns couldn't be read", "Try again shortly.")
          )
        );

      if (HistoryOutcome.$is("Withheld")(transcript))
        return yield* withheld(transcript.reference, transcript.review);

      if (!HistoryOutcome.$is("Text")(transcript)) return yield* notHere;

      return text([
        `Task ${attempt.taskId} · Attempt ${attempt.id}`,
        transcript.text,
        "Next: Steer with message, or review its Claim when it arrives.",
      ]);
    }),
    { annotations: READ_ONLY }
  );

const describeFinished = (outcome: { readonly finished: ReadonlyArray<Finished> }) =>
  outcome.finished.flatMap(({ task, command }) => {
    if (command === null) return [`Finished: ${task.description}`];
    const exit = command.exitCode === null ? command.status : `exit ${command.exitCode}`;
    const tail = command.output.trimEnd().split("\n").slice(-20).join("\n");

    return [`Finished: ${task.description} (${exit})`, ...(tail === "" ? [] : [tail])];
  });

const waitText = (outcome: WaitOutcome, seconds: number) =>
  WaitOutcome.$match(outcome, {
    Unavailable: () =>
      Effect.fail(rejection("E-NOT-READY", "Waiting isn't connected", "Continue without waiting.")),
    NotFound: () =>
      Effect.fail(
        rejection("E-SESSION", "This session isn't on this Host", "Continue without waiting.")
      ),
    Idle: ({ task }) =>
      Effect.succeed(
        text([
          task === null
            ? "No background commands are running."
            : `No background command ${task} is running, and none with that id is in the last few Turns.`,
          "Next: Continue.",
        ])
      ),
    Finished: (finished) =>
      Effect.succeed(text([...describeFinished(finished), "Next: Continue with the results."])),
    Running: ({ running, finished }) =>
      Effect.succeed(
        text([
          ...describeFinished({ finished }),
          `Still running after ${seconds}s:`,
          ...running.map((task) => `- ${task.id}: ${task.description}`),
          "Next: Call wait_for_command again to keep waiting, or continue other work.",
        ])
      ),
  });

/** Every binding: a Codex session has no Monitor of its own to wait on its background commands. */
export const waitForCommandTool = (sessionId: SessionId, sessions: SessionTools) =>
  sessionTool(
    "wait_for_command",
    `Wait until this session's background commands finish, instead of polling them: all of them, or the one whose id is task. Returns each finished command's exit and output tail, or what is still running after timeoutSeconds (default ${DEFAULT_WAIT_SECONDS}, at most ${WAIT_LIMIT_SECONDS}); call again to keep waiting.`,
    Schema.Struct({
      task: Schema.optionalKey(
        Schema.NonEmptyString.annotate({
          description: "One background command's id; default all of this session's.",
        })
      ),
      timeoutSeconds: Schema.optionalKey(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: WAIT_LIMIT_SECONDS })).annotate({
          description: `Seconds to wait: 1 to ${WAIT_LIMIT_SECONDS}, default ${DEFAULT_WAIT_SECONDS}.`,
        })
      ),
    }),
    (input) => {
      const seconds = input.timeoutSeconds ?? DEFAULT_WAIT_SECONDS;

      return sessions
        .waitForCommand(sessionId, { task: input.task ?? null, timeoutMs: seconds * 1000 })
        .pipe(Effect.flatMap((outcome) => waitText(outcome, seconds)));
    },
    { annotations: READ_ONLY }
  );

const NotifyInputSchema = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)).annotate({
    description: "The notification's title: 1 to 80 characters.",
  }),
  body: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(400)).annotate({
      description: "Optional detail under the title, up to 400 characters.",
    })
  ),
});

const notifyText = (outcome: NotifyOutcome) =>
  NotifyOutcome.$match(outcome, {
    Sent: () => Effect.succeed(text(["Notification sent.", "Next: Continue."])),
    AlreadySent: () =>
      Effect.succeed(text(["This notification was already sent.", "Next: Continue."])),
    Collapsed: () =>
      Effect.succeed(
        text([
          "Polaris already notified the user about this session moments ago, so this one was folded into it.",
          "Next: Continue.",
        ])
      ),
    Suppressed: () =>
      Effect.fail(
        rejection(
          "E-NOTIFY-ROUTED",
          "This turn cannot notify the user directly",
          "Use message_user as Navigator, or ask as Lead."
        )
      ),
    NotFound: () =>
      Effect.fail(
        rejection("E-SESSION", "This session can't notify", "Continue without notifying.")
      ),
    RateLimited: ({ retryInSeconds }) =>
      Effect.fail(
        rejection(
          "E-RATE",
          "This session notified the user moments ago",
          `Fold this into your next update, or notify again in ${retryInSeconds}s.`
        )
      ),
  });

/** Every binding: a notification on the user's Mac and phone, at most one per 30s per session. */
export const notifyTool = (
  sessionId: SessionId,
  sessions: SessionTools,
  ids: Idempotency
): BoundTool => {
  const send = (rest: typeof Schema.Json.Type, requestId: string | undefined) =>
    Schema.decodeUnknownEffect(NotifyInputSchema)(rest, inputDecodeOptions).pipe(
      Effect.mapError((error) => inputRejection("notify", error, rest)),
      Effect.flatMap((decoded) => {
        const call = ids.begin(sessionId, "notify", requestId, rest);

        return sessions
          .notify(sessionId, { title: decoded.title, body: decoded.body ?? "" }, call.id)
          .pipe(
            Effect.mapError(() =>
              rejection("E-NOTIFY", "The notification couldn't be recorded", "Try again.")
            ),
            Effect.flatMap(notifyText),
            Effect.tapError(() => Effect.sync(call.rejected))
          );
      })
    );

  return {
    name: "notify",
    description:
      "Send the user a notification on their desktop and phone: a short title and an optional body. Use it for news the user would want while away (done, blocked, needs a decision), not for progress. Polaris already notifies the user of your questions to them, approvals and handed-up Claims; don't repeat those. At most one every 30s per session. An attached Lead uses ask and a Navigator uses message_user. A released Navigator can notify on its final outcome turn.",
    inputSchema: withRequestId(jsonSchema(NotifyInputSchema)),
    call: (input) =>
      Effect.runPromise(
        splitRequestId(input).pipe(
          Effect.mapError((error) => requestIdRejection("notify", error, input)),
          Effect.flatMap(({ requestId, rest }) => send(rest, requestId)),
          Effect.catchTag("ConstellationRejected", (error) => Effect.succeed(errorResult(error)))
        )
      ),
  };
};
