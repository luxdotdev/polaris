/** Handlers for the Terminal RPCs. */
import {
  NotFound,
  TerminalAttachBinary,
  TerminalCompletionError,
  type TerminalId,
  TerminalRpcs,
} from "@polaris/protocol";
import { Context, Deferred, Effect, Exit, Stream } from "effect";
import { BlobChannel, ServiceError } from "../services.ts";
import { EventStore } from "../store/EventStore.ts";
import { cacheDaemonBuild } from "../transport/lazyBuild.ts";
import { terminalEnvironmentForCwd } from "./environment.ts";
import { TerminalItem, type TerminalOutput, Terminals } from "./Terminals.ts";

export { TerminalRpcs };

const BinaryItem = TerminalAttachBinary.successSchema.success;

type BinaryItem = typeof BinaryItem.Type;

/**
 * `terminal.attachBinary`: the terminal's output (scrollback, then live) as
 * one long-lived blob, then `Exit`. The blob is sent from the connection's
 * scope, so ending this stream early (the Client detached) stops it.
 */
export const attachBinary = (
  terminals: Terminals["Service"],
  terminalId: TerminalId
): Stream.Stream<BinaryItem, NotFound, BlobChannel> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const shellIntegration = yield* terminals.shellIntegration(terminalId);

      const blobs = yield* BlobChannel;
      const exit = yield* Deferred.make<number | null>();
      const detached = yield* Deferred.make<void>();
      const replayReady = yield* Deferred.make<number>();
      let sawReplay = false;

      /** Output continues the blob; `Exit` settles `exit` and ends it. */
      const isOutput = (item: TerminalItem): item is TerminalOutput =>
        TerminalItem.match(item, {
          Output: () => true,
          Exit: ({ code }) => {
            Deferred.doneUnsafe(exit, Exit.succeed(code));

            return false;
          },
        });

      const output = terminals.attach(terminalId).pipe(
        Stream.takeWhile(isOutput),
        Stream.map((item) => {
          if (!sawReplay) {
            sawReplay = true;
            Deferred.doneUnsafe(replayReady, Exit.succeed(item.replayBytes ?? 0));
          }

          return item.data;
        }),
        Stream.interruptWhen(Deferred.await(detached)),
        Stream.mapError(
          (error) => new ServiceError({ service: "terminal", message: `${error.what} gone` })
        ),
        // Closed between the check above and the attach: report it as ended.
        Stream.ensuring(
          Effect.sync(() => {
            Deferred.doneUnsafe(replayReady, Exit.succeed(0));
            Deferred.doneUnsafe(exit, Exit.succeed(null));
          })
        )
      );

      const blobId = yield* blobs.offer(output);
      const replayBytes = yield* Deferred.await(replayReady);

      return Stream.concat(
        Stream.succeed<BinaryItem>(
          BinaryItem.cases.Output.make({ blobId, ...shellIntegration, replayBytes })
        ),
        Stream.fromEffect(
          Effect.map(Deferred.await(exit), (code): BinaryItem =>
            BinaryItem.cases.Exit.make({ code })
          )
        )
      ).pipe(
        Stream.onExit((result) =>
          Exit.isSuccess(result) ? Effect.void : Deferred.succeed(detached, undefined)
        )
      );
    })
  );

/** Loads terminal completion on first use; a test provides a load that fails. */
export const TerminalCompletionModule = Context.Reference("polaris/TerminalCompletionModule", {
  defaultValue: () => () => import("./completion/index.ts"),
});

/**
 * Requires `Terminals` (from `TerminalsLive`) and `EventStore` (which Review Checkouts
 * exist), and `BlobChannel` per request.
 */
export const TerminalRpcsLive = TerminalRpcs.toLayer(
  Effect.gen(function* () {
    const terminals = yield* Terminals;
    const store = yield* EventStore;
    const loadCompletion = yield* TerminalCompletionModule;

    const completion = yield* cacheDaemonBuild(
      Effect.tryPromise({
        try: async () => {
          const { terminalCompletion } = await loadCompletion();

          return terminalCompletion(terminals, store.model);
        },
        catch: (cause) => cause,
      }).pipe(
        Effect.tapCause((cause) => Effect.logWarning("loading terminal completion", cause)),
        Effect.mapError(
          () => new TerminalCompletionError({ message: "Could not load terminal completion" })
        )
      )
    );

    return TerminalRpcs.of({
      "terminal.open": (payload) =>
        terminals
          .open({
            ...payload,
            environment: (cwd) =>
              Effect.flatMap(store.model, (model) =>
                Effect.promise((signal) => terminalEnvironmentForCwd(model, cwd, signal))
              ),
          })
          .pipe(
            Effect.flatMap((terminalId) =>
              terminals.shellIntegration(terminalId).pipe(
                Effect.orElseSucceed(() => ({})),
                Effect.map((metadata) => ({ terminalId, ...metadata }))
              )
            )
          ),
      "terminal.attach": ({ terminalId }) => terminals.attach(terminalId),
      "terminal.attachBinary": ({ terminalId }) => attachBinary(terminals, terminalId),
      "terminal.input": ({ terminalId, data }) => terminals.input(terminalId, data),
      "terminal.completionGenerate": (request) =>
        Effect.flatMap(completion, (loaded) => loaded.generate(request)),
      "terminal.resize": ({ terminalId, cols, rows }) => terminals.resize(terminalId, cols, rows),
      "terminal.close": ({ terminalId }) => terminals.close(terminalId),
    });
  })
);
