import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  CommandId,
  ConstellationCommand,
  DomainEvent,
  ReviewAction,
  TurnItem,
} from "@polaris/protocol";
import { Clock, Deferred, Effect, Layer } from "effect";
import { setup, signal, wait, WORKER } from "../../constellation/delivery/testing.ts";
import { newTurn } from "../../constellation/delivery/turns.ts";
import { engineDeliveryLayer } from "../../constellation/delivery/engine.ts";
import { ConstellationDelivery } from "../../constellation/delivery/index.ts";
import { ConstellationOwner } from "../../constellation/runtime.ts";
import { Constellations } from "../../constellation/service.ts";
import { workingAttemptsLayer } from "../../constellation/working.ts";
import { CID, HOST, draft } from "../../engine/constellation.testing.ts";
import { Engine } from "../../engine/Engine.ts";
import { engineLayer, makeFakeDriver, makeFakes, waitFor } from "../../engine/testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { McpBinding } from "../../mcp/binding.ts";
import { revokeMcpBindings } from "../../mcp/revoke.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { unavailableCommands } from "../../mcp/tools.ts";
import { attachConstellation, type ConstellationAttachment } from "../constellation/index.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { FX } from "./harnesses.ts";
import { fxProviderFailure, retryClock } from "./testing/fxFailure.ts";
import { fakeBinary } from "./testing/harness.ts";

const workerRuntime = (beforeSettlementRevoke: Effect.Effect<void>) =>
  Layer.unwrap(
    Effect.map(McpTokens, (tokens) =>
      workingAttemptsLayer({
        runtime: {
          prepare: (_binding, command) =>
            Effect.succeed({
              attempts: ConstellationCommand.guards.Dispatch(command) ? [draft()] : [],
              newLeadSessionId: null,
              claimProbe: null,
              recordedChecks: [],
            }),
          afterCommit: () => Effect.void,
          resumeWorking: () => Effect.void,
        },
        acquireWorker: () => Effect.void,
        startWorker: () => Effect.void,
        resumeWorker: () => Effect.void,
        failed: () => Effect.void,
        eventCommitted: (event) =>
          (DomainEvent.guards.AttemptSettled(event) ? beforeSettlementRevoke : Effect.void).pipe(
            Effect.andThen(revokeMcpBindings(event)),
            Effect.provideService(McpTokens, tokens),
            Effect.orDie
          ),
      })
    )
  );

const stopAttempt = (attemptId: ReturnType<typeof draft>["id"]) =>
  Effect.flatMap(Constellations, (service) =>
    service.command(
      { kind: "user" },
      CommandId.make("attempt-stop"),
      ConstellationCommand.cases.Review.make({
        constellationId: CID,
        attemptId,
        revision: 0,
        action: ReviewAction.cases.Stop.make({ reason: "No longer needed" }),
      })
    )
  );

test.each(["Review Stop", "Worker binding revocation"])(
  "%s cancels fx backoff without advancing the clock",
  async (kind) => {
    const fake = fakeBinary({ fxJournal: true, prompts: [fxProviderFailure, { steps: [] }] });

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const driver = yield* makeAcpDriver({
              harness: { ...FX, configDir: () => join(fake.dir, "fx") },
              binaryPath: () => fake.binary,
              bridgeDir: join(fake.dir, "bridge"),
            });

            const entered = yield* Deferred.make<void>();
            const allowRevoke = yield* Deferred.make<void>();

            const clock = yield* retryClock((ms) =>
              ms === 15_000
                ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never))
                : undefined
            );

            let attachment: ConstellationAttachment | undefined;

            const engineAndStore = engineLayer({
              filename: join(fake.dir, "state.sqlite"),
              fakes: makeFakes(),
              drivers: [
                makeFakeDriver("codex"),
                {
                  ...makeFakeDriver("fx"),
                  driver: {
                    ...driver,
                    open: (options) =>
                      Effect.map(
                        driver.open({
                          ...options,
                          constellations: attachment === undefined ? [] : [attachment],
                        }),
                        (session) => ({
                          ...session,
                          sendTurn: (input, delivery) =>
                            session
                              .sendTurn(input, delivery)
                              .pipe(Effect.provideService(Clock.Clock, clock)),
                        })
                      ),
                  },
                },
              ],
            });

            const layer = Layer.mergeAll(Constellations.layer, ConstellationDelivery.layer).pipe(
              Layer.provideMerge(workerRuntime(Deferred.await(allowRevoke))),
              Layer.provideMerge(engineDeliveryLayer),
              Layer.provideMerge(McpTokens.layer(join(fake.dir, "tokens.sqlite"))),
              Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
              Layer.provideMerge(engineAndStore)
            );

            yield* Effect.gen(function* () {
              yield* setup(undefined, "fx");
              yield* (yield* ConstellationDelivery).start();
              const engine = yield* Engine;
              const store = yield* EventStore;
              const tokens = yield* McpTokens;
              const attemptId = draft().id;
              attachment = yield* attachConstellation(
                McpBinding.cases.Worker.make({
                  sessionId: WORKER,
                  constellationId: CID,
                  attemptId,
                }),
                "http://127.0.0.1:12345",
                unavailableCommands
              );
              const token = new URL(attachment.url).pathname.slice("/mcp/".length);
              const session = (yield* store.model).sessions.get(WORKER)?.session;

              if (session === undefined) throw new Error("Worker Session not prepared");
              expect(yield* tokens.authenticate(token)).not.toBeNull();

              const turn = newTurn(
                session,
                "Just reply pong",
                new Date().toISOString(),
                "a1:start"
              );

              yield* signal(WORKER, { type: "turn.send", turn });
              yield* engine.runCommittedTurn(turn, turn.prompt);
              yield* Deferred.await(entered);

              if (kind === "Review Stop") yield* stopAttempt(attemptId);
              else yield* tokens.revokeAttempt(attemptId);

              const final = yield* waitFor(
                (model) => model.sessions.get(WORKER)?.turns.at(-1)?.endedAt != null,
                15_000
              );

              const items = yield* store.readTurnItems({
                turnIds: [turn.id],
                upTo: final.sequence,
              });

              const ended = final.sessions.get(WORKER)?.turns.at(-1);
              expect(ended?.status).toBe("interrupted");
              expect(ended?.interruptRequestedAt).toBeNull();
              expect(final.constellations.get(CID)?.graph.attempts[0]?.state).toBe(
                kind === "Review Stop" ? "lost" : "working"
              );
              expect(
                fake.received().filter((frame) => frame.method === "session/prompt")
              ).toHaveLength(1);
              expect((items.get(turn.id) ?? []).filter(TurnItem.guards.Error)).toEqual([]);

              if (kind === "Review Stop") {
                expect(yield* tokens.authenticate(token)).not.toBeNull();
                yield* Deferred.succeed(allowRevoke, undefined);
              }

              yield* wait(() =>
                tokens.authenticate(token).pipe(
                  Effect.map((binding) => binding === null),
                  Effect.orDie
                )
              );
            }).pipe(Effect.provide(layer));
          })
        ).pipe(Effect.timeout("15 seconds"))
      );
    } finally {
      fake.remove();
    }
  },
  60_000
);
