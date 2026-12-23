import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  CommandId,
  DomainEvent,
  LEAD_QUESTION_ATTEMPT_ID,
  MessageTarget,
  SessionId,
  SetConstellationStateAction,
  TurnItem,
} from "@polaris/protocol";
import { Cause, Clock, Effect, Exit } from "effect";
import { TestClock } from "effect/testing";
import { C, CID, HOST } from "../../engine/constellation.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { LEAD, NAV, navigator, seed, start } from "../navigator/navigator.testing.ts";
import { ConstellationOwner } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { ConstellationSessionEffects, type DeliverySessionEffects } from "./inputs.ts";
import { deliverLocalInput } from "./local.ts";
import { pendingInputs } from "./messages.ts";
import { finish, send, session, signal, world } from "./testing.ts";
import { NAVIGATOR_DIGEST_CEILING_MS } from "./watch.ts";
import { deliverWatch } from "./watchTurn.ts";

const NEXT = SessionId.make("next-lead");

const clock = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString());

const command = () => CommandId.make(crypto.randomUUID());

const record = Effect.gen(function* () {
  return (yield* (yield* EventStore).model).constellations.get(CID)!;
});

const endLead = Effect.fnUntraced(function* (id: SessionId, text: string) {
  const store = yield* EventStore;
  const turn = (yield* store.model).sessions.get(id)!.turns.find((t) => t.status === "working")!;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: id,
          turnId: turn.id,
          subagentId: null,
          item: TurnItem.cases.AssistantMessage.make({ id: crypto.randomUUID(), text }),
        }),
      ]),
  });
  yield* finish(id, "completed", yield* clock);

  return turn.id;
});

const due = Effect.gen(function* () {
  yield* TestClock.setTime(Date.now());
  yield* seed;
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([DomainEvent.cases.SessionCreated.make({ session: session(NEXT) })]),
  });
  yield* (yield* Constellations).command(navigator, command(), start());
  yield* send(NAV, "Hold this Turn open");
  yield* signal(NAV, { type: "harness.opened" });
  const ended = yield* endLead(LEAD, "Original Lead summary.");
  yield* TestClock.adjust(NAVIGATOR_DIGEST_CEILING_MS);

  return ended;
});

const handover = Effect.gen(function* () {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed([
        DomainEvent.cases.LeadChanged.make({
          constellationId: CID,
          revision: model.constellations.get(CID)!.graph.revision + 1,
          from: LEAD,
          to: NEXT,
          summary: "Next Lead takes over.",
          requestId: null,
        }),
      ]),
  });
});

const message = (id: SessionId, text: string) =>
  Effect.gen(function* () {
    yield* (yield* Constellations).command(
      { kind: "session", sessionId: id },
      command(),
      C.Message.make({
        constellationId: CID,
        target: MessageTarget.cases.Navigator.make({}),
        text,
      })
    );
  });

const questionText = "Which column is authoritative?";

const correlatedReply = Effect.fnUntraced(function* (text: string) {
  const graphs = yield* Constellations;
  yield* send(LEAD, "Keep working");
  yield* signal(LEAD, { type: "harness.opened" });
  yield* graphs.command(
    navigator,
    command(),
    C.Message.make({
      constellationId: CID,
      target: MessageTarget.cases.Lead.make({}),
      text: "Check the imported rows.",
    })
  );
  const input = pendingInputs(yield* record).find(({ sessionId }) => sessionId === LEAD);

  if (input === undefined) throw new Error("No queued Navigator input");
  yield* deliverLocalInput(CID, input).pipe(Effect.provideService(ConstellationOwner, HOST));
  yield* graphs.command(
    { kind: "session", sessionId: LEAD },
    command(),
    C.LeadAsk.make({ constellationId: CID, text: questionText, blocking: true })
  );
  const questionId = (yield* record).graph.openQuestions[0]?.question.id;

  if (questionId === undefined) throw new Error("The Lead question did not open");
  yield* graphs.command(
    navigator,
    command(),
    C.Escalate.make({ constellationId: CID, attemptId: LEAD_QUESTION_ATTEMPT_ID, questionId })
  );
  yield* endLead(LEAD, text);
});

const deliver = deliverWatch(CID, undefined).pipe(Effect.provideService(ConstellationOwner, HOST));

const withSteer = (steer: DeliverySessionEffects["steer"]) =>
  Effect.gen(function* () {
    const effects = yield* ConstellationSessionEffects;

    return yield* deliver.pipe(
      Effect.provideService(ConstellationSessionEffects, { ...effects, steer })
    );
  });

test("a live steer receipt covers the original prefix, not a concurrent Lead handover", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      const ended = yield* due;
      yield* message(LEAD, "Original Lead signal.");
      const snapshotRevision = (yield* record).graph.revision;
      const graphs = yield* Constellations;
      const store = yield* EventStore;
      const prompts: string[] = [];

      const mark = yield* withSteer((_id, text) =>
        Effect.gen(function* () {
          prompts.push(text);
          yield* handover;
          yield* send(NEXT, "Continue the handover");
          yield* endLead(NEXT, "Replacement Lead summary.");
          yield* message(NEXT, "Replacement Lead signal.");

          return true;
        }).pipe(
          Effect.provideService(Constellations, graphs),
          Effect.provideService(EventStore, store),
          Effect.orDie
        )
      );

      expect(mark?.revision).toBe(snapshotRevision);
      const suffix = (yield* record).watch!;
      expect(suffix.watched).toEqual(new Set([ended]));
      expect([...suffix.signals.values()].map(({ cause }) => cause)).toEqual([
        "handover",
        "Lead message",
      ]);
      expect(suffix.pending.size).toBe(1);
      expect(prompts[0]).toContain("Original Lead signal.");
      expect(prompts[0]).not.toContain("Replacement Lead signal.");
      const receiptRevision = (yield* record).graph.revision;
      expect(receiptRevision).toBeGreaterThan(Math.max(...suffix.signals.keys()));

      yield* TestClock.adjust(2000);
      yield* deliver;
      expect(w.steers).toHaveLength(1);
      expect(w.steers[0]).toContain("Replacement Lead summary.");
      expect(w.steers[0]).not.toContain("Original Lead signal.");
    })
  );
});

test("a refused steer stays due but graph refreshes cannot retry it before a Navigator Session event", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      const ended = yield* due;
      let attempts = 0;

      const refuse = () =>
        Effect.sync(() => {
          attempts++;

          return false;
        });

      expect(yield* withSteer(refuse)).toBeNull();
      expect((yield* record).watch?.pending.has(ended)).toBe(true);
      yield* message(LEAD, "New signal, but the Navigator has not moved.");
      expect(yield* withSteer(refuse)).toBeNull();
      expect(attempts).toBe(1);

      yield* finish(NAV, "completed", yield* clock);
      yield* deliver;
      expect(w.turns.at(-1)?.trigger).toMatchObject({ leadTurnIds: [ended] });
    })
  );
});

test("a receipt for an active steer does not spend a final watch released while it was in flight", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      const ended = yield* due;
      const graphs = yield* Constellations;

      const mark = yield* withSteer(() =>
        Effect.gen(function* () {
          for (const action of [
            SetConstellationStateAction.cases.Resume.make({}),
            SetConstellationStateAction.cases.Complete.make({}),
          ])
            yield* graphs.command(
              { kind: "user" },
              command(),
              C.SetState.make({ constellationId: CID, action })
            );

          return true;
        }).pipe(Effect.orDie)
      );

      expect(mark).not.toBeNull();
      expect((yield* record).watch?.watched.has(ended)).toBe(true);
      expect((yield* record).watch?.final).toMatchObject({ sessionId: NAV });

      yield* finish(NAV, "completed", yield* clock);
      yield* deliver;
      expect(w.turns.at(-1)?.trigger).toMatchObject({ leadTurnIds: [], final: true });
    })
  );
});

test.each([false, true])(
  "ambiguous SQLite steer recovery never resends a steer (wake signal: %s)",
  async (wake) => {
    const dir = newTempDir("watch-steer-restart-");
    const file = join(dir, "state.sqlite");
    let crashAt = 0;
    let deliveryId = "";
    const signalText = "Please check the input format.";
    const laterText = "A new question arrived after preparation.";
    const replyText = "The imported rows all match.";
    const newerText = "A newer unrelated Lead Turn ended.";

    try {
      const crash = await world(file).run(
        Effect.gen(function* () {
          yield* due;

          if (wake) {
            yield* message(LEAD, signalText);
            yield* correlatedReply(replyText);
          }

          crashAt = yield* Clock.currentTimeMillis;
          const store = yield* EventStore;
          const graphs = yield* Constellations;
          yield* withSteer((_id, text) =>
            Effect.gen(function* () {
              const events = yield* store.readConstellationEvents({
                constellationId: CID,
                after: 0,
                upTo: Number.MAX_SAFE_INTEGER,
              });

              const prepared = events
                .map(({ event }) => event)
                .filter(DomainEvent.guards.NavigatorWatched)
                .find((event) => event.phase === "prepared");

              expect(prepared?.prefix?.turnEnds).toHaveLength(wake ? 2 : 1);
              deliveryId = `${CID}:${prepared!.revision}`;
              expect(text).toContain(`Navigator delivery ${deliveryId}.`);

              if (wake) {
                yield* message(LEAD, laterText);
                yield* send(LEAD, "Keep working");
                yield* endLead(LEAD, newerText);
              }

              return yield* Effect.die(new Error("lost Harness receipt"));
            }).pipe(
              Effect.provideService(Constellations, graphs),
              Effect.provideService(EventStore, store),
              Effect.orDie
            )
          );
        }).pipe(Effect.exit)
      );

      expect(Exit.isFailure(crash) ? Cause.pretty(crash.cause) : "").toContain(
        "lost Harness receipt"
      );

      const restarted = world(file);
      await restarted.run(
        Effect.gen(function* () {
          yield* TestClock.setTime(crashAt + 2000);
          yield* deliver;
          expect(restarted.steers).toEqual([]);
          expect(restarted.turns).toEqual([]);
          expect((yield* record).watch?.pending.size).toBe(wake ? 2 : 0);

          const historical = yield* (yield* EventStore).readEvents({
            after: 0,
            upTo: Number.MAX_SAFE_INTEGER,
            sessionId: LEAD,
          });

          const leadTexts = historical.flatMap(({ event }) =>
            DomainEvent.guards.TurnItemCompleted(event) &&
            TurnItem.guards.AssistantMessage(event.item)
              ? [event.item.text]
              : []
          );

          expect(leadTexts).toContain("Original Lead summary.");

          yield* finish(NAV, "completed", yield* clock);
          yield* deliver;

          if (wake) {
            const prompt = restarted.turns[0]!.prompt;

            const [recovered, suffix] = prompt.split(
              "New items and current status (not covered by the restart marker):"
            );

            expect(recovered).toContain(
              `Navigator delivery ${deliveryId}: redelivered after a Daemon restart; ignore if already seen.`
            );
            expect(recovered).toContain(signalText);
            expect(recovered).toContain(replyText);
            expect(recovered).toContain(
              `@lead asks (questionId q1, blocking, escalated: only the user answers): ${questionText}`
            );
            expect(recovered).not.toContain(laterText);
            expect(recovered).not.toContain(newerText);
            expect(suffix).toContain(laterText);
            expect(suffix).toContain(newerText);
            expect(suffix).not.toContain(signalText);
            expect(suffix).not.toContain(replyText);
            expect(suffix).not.toContain(questionText);
            expect(prompt).not.toContain("Original Lead summary.");
            yield* finish(NAV, "completed", yield* clock);
            yield* deliver;
          }

          expect(restarted.turns).toHaveLength(wake ? 1 : 0);
        })
      );
    } finally {
      removeTempDir(dir);
    }
  }
);

test.each(["accepted", "recovered"] as const)(
  "a reply receipt that lands during a steer keeps its Lead Turn owed (steer %s)",
  async (outcome) => {
    const w = world();
    await w.run(
      Effect.gen(function* () {
        const replied = yield* due;
        yield* send(LEAD, "Keep working");
        const latest = yield* endLead(LEAD, "A newer routine end.");
        yield* message(LEAD, "Please check the input format.");
        yield* TestClock.adjust(2000);
        const store = yield* EventStore;
        const graphs = yield* Constellations;

        yield* withSteer(() =>
          Effect.gen(function* () {
            yield* graphs.command(
              navigator,
              command(),
              C.Message.make({
                constellationId: CID,
                target: MessageTarget.cases.Lead.make({}),
                text: "Check the imported rows.",
              })
            );
            const input = pendingInputs(yield* record).find(({ sessionId }) => sessionId === LEAD)!;
            const at = yield* clock;
            yield* store.commit({
              commandId: null,
              decide: (model) =>
                Effect.succeed([
                  DomainEvent.cases.WorkerInputDelivered.make({
                    constellationId: CID,
                    revision: model.constellations.get(CID)!.graph.revision + 1,
                    id: input.id,
                    sessionId: LEAD,
                    at,
                    turnId: replied,
                  }),
                ]),
            });

            return outcome === "accepted" ? true : yield* Effect.die("lost Harness receipt");
          }).pipe(Effect.provideService(EventStore, store), Effect.orDie)
        ).pipe(Effect.exit);

        yield* finish(NAV, "completed", yield* clock);
        yield* TestClock.adjust(2000);
        yield* deliver;
        const watch = (yield* record).watch!;
        expect(watch.pending.size).toBe(0);
        expect(watch.watched).toEqual(new Set([replied, latest]));
        const turn = w.turns.at(-1)!;
        expect(turn.trigger).toMatchObject({ leadTurnIds: [replied] });

        const recoveredPart = turn.prompt.split("New items and current status")[0];
        expect(recoveredPart).toContain("Original Lead summary.");
        expect(turn.prompt.includes("redelivered after a Daemon restart")).toBe(
          outcome === "recovered"
        );
      })
    );
  }
);
