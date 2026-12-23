import type { SessionId } from "@polaris/protocol";
import { Context, Effect, Layer, Scope, Stream } from "effect";
import { cacheScopedBuild } from "../../transport/lazyBuild.ts";
import { HarnessError, type HarnessEvent } from "../HarnessDriver.ts";

/** The Daemon's loopback listener for Claude Code's In Terminal sessions. */
export class ClaudeHookReceiver extends Context.Service<
  ClaudeHookReceiver,
  {
    readonly prepare: (options: {
      readonly sessionId: SessionId;
      readonly cursor: string | null;
    }) => Effect.Effect<{ readonly settingsPath: string }, HarnessError>;
    readonly events: (sessionId: SessionId) => Stream.Stream<HarnessEvent>;
    readonly release: (sessionId: SessionId) => Effect.Effect<void>;
  }
>()("polaris/daemon/harness/claude/ClaudeHookReceiver") {
  static layerAt = (settingsDir?: string) =>
    Layer.effect(
      ClaudeHookReceiver,
      Effect.gen(function* () {
        const scope = yield* Effect.scope;

        const unavailable = (cause: unknown) =>
          new HarnessError({
            harness: "claude",
            message: "Could not start the terminal hooks",
            cause,
          });

        const load = yield* cacheScopedBuild(scope, (attempt) =>
          Effect.tryPromise({ try: () => import("./hooks.ts"), catch: unavailable }).pipe(
            Effect.flatMap(({ makeHookReceiver }) => makeHookReceiver({ settingsDir })),
            Effect.catchDefect((cause) => Effect.fail(unavailable(cause))),
            Scope.provide(attempt)
          )
        );

        return ClaudeHookReceiver.of({
          prepare: (options) => Effect.flatMap(load, (receiver) => receiver.prepare(options)),
          events: (sessionId) =>
            Stream.unwrap(Effect.map(load, (receiver) => receiver.events(sessionId))).pipe(
              Stream.catch(() => Stream.empty)
            ),
          release: (sessionId) =>
            Effect.flatMap(load, (receiver) => receiver.release(sessionId)).pipe(Effect.ignore),
        });
      })
    );

  static readonly layer = ClaudeHookReceiver.layerAt();
}
