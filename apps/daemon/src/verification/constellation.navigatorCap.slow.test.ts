/**
 * A long routine digest outlives the Lead Session snapshot and never depends on reply correlation.
 */
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CommandId,
  ConstellationSettings,
  DomainEvent,
  type EventEnvelope,
  SessionId,
  TurnItem,
  Workspace,
  watchTriggered,
} from "@polaris/protocol";
import { Clock, Effect, Predicate } from "effect";
import { TestClock } from "effect/testing";
import { ConstellationDelivery } from "../constellation/delivery/index.ts";
import { finish, send, session, world } from "../constellation/delivery/testing.ts";
import { navigatorLeadId } from "../constellation/navigator/index.ts";
import { Constellations } from "../constellation/service.ts";
import { AT, C, CID, HOST, WS } from "../engine/constellation.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { emptyReference, foldReference } from "./constellation.reference.testing.ts";

const NAV = SessionId.make("navigator");

const LEAD = navigatorLeadId(CID);

const clock = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString());

/** Committed events as trace batches: neighbours of one command and instant are one commit. */
const batchesOf = (envelopes: ReadonlyArray<EventEnvelope>) => {
  const batches: Array<{ hostId: string; events: Array<DomainEvent>; last: EventEnvelope }> = [];

  for (const envelope of envelopes) {
    const previous = batches.at(-1);

    if (
      previous !== undefined &&
      previous.last.commandId === envelope.commandId &&
      previous.last.occurredAt === envelope.occurredAt
    ) {
      previous.events.push(envelope.event);
      previous.last = envelope;
    } else batches.push({ hostId: HOST, events: [envelope.event], last: envelope });
  }

  return batches.map(({ hostId, events }) => ({ hostId, events }));
};

test("routine Lead Turns outlive the Session snapshot and share one digest", async () => {
  const w = world();

  const watchTurns = () => w.turns.filter((t) => t.sessionId === NAV && watchTriggered(t.trigger));

  await w.run(
    Effect.gen(function* () {
      // Session commits read the wall clock; start the Clock the graph reads beside it.
      yield* TestClock.setTime(Date.now());
      const store = yield* EventStore;
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.WorkspaceRegistered.make({
              workspace: new Workspace({
                id: WS,
                path: "/tmp",
                name: "test",
                isGitRepo: true,
                worktreeRoot: "/tmp/trees",
                hidden: false,
                registeredAt: AT,
              }),
            }),
            DomainEvent.cases.SessionCreated.make({ session: session(NAV) }),
          ]),
      });
      const graphs = yield* Constellations;
      let commands = 0;

      const navigator = (input: Parameters<typeof graphs.command>[2]) =>
        graphs.command(
          { kind: "session", sessionId: NAV },
          CommandId.make(`command-${commands++}`),
          input
        );

      yield* navigator(
        C.Plan.make({
          constellationId: CID,
          start: {
            workspaceId: WS,
            name: "Build",
            leadSessionId: NAV,
            settings: new ConstellationSettings({ navigator: true }),
          },
          operations: [],
        })
      );
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();

      /** The Lead's working Turn says `text` and ends. */
      const leadEnds = Effect.fnUntraced(function* (text: string) {
        const turn = (yield* store.model).sessions
          .get(LEAD)!
          .turns.find((t) => t.status === "working")!;

        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.TurnItemCompleted.make({
                sessionId: LEAD,
                turnId: turn.id,
                subagentId: null,
                item: TurnItem.cases.AssistantMessage.make({ id: crypto.randomUUID(), text }),
              }),
            ]),
        });
        yield* finish(LEAD, "completed", yield* clock);

        return turn.id;
      });

      /** Waits out the window; the Lead Turns each Watch Turn it delivered covers. */
      const settle = Effect.gen(function* () {
        const before = watchTurns().length;
        yield* delivery.flush();
        yield* TestClock.adjust(60000);
        yield* delivery.flush();
        const delivered = watchTurns().slice(before);

        if (delivered.length > 0) yield* finish(NAV, "completed", yield* clock);

        return delivered.map((t) => (watchTriggered(t.trigger) ? t.trigger.leadTurnIds : []));
      });

      const ends = [yield* leadEnds("Planned.")];

      for (let n = 0; n < 35; n++) {
        yield* send(LEAD, `Continue ${n}.`);
        ends.push(yield* leadEnds(`Routine progress ${n}.`));
      }

      expect(yield* settle).toEqual([]);
      expect((yield* store.model).sessions.get(LEAD)?.turns.some((t) => t.id === ends[0])).toBe(
        false
      );

      yield* TestClock.adjust(28 * 60_000);
      expect(yield* settle).toEqual([ends]);

      const { sequence } = yield* store.model;
      const range = { after: 0, upTo: sequence };

      const committed = [
        ...(yield* store.readConstellationEvents({ ...range, constellationId: CID })),
        ...(yield* store.readEvents({ ...range, sessionId: LEAD })),
        ...(yield* store.readEvents({ ...range, sessionId: NAV })),
      ]
        .filter((e, index, all) => all.findIndex((o) => o.sequence === e.sequence) === index)
        .sort((a, b) => a.sequence - b.sequence);

      const batches = batchesOf(committed);
      const ref = emptyReference();

      // The reference throws on a Watch Turn that leaves part of its window out.
      for (const batch of batches) foldReference(ref, batch.events);
      expect(ref.unwatched.size).toBe(0);
      expect(ref.watched.size).toBe(36);
      expect(committed.filter((e) => Predicate.isTagged(e.event, "NavigatorWatched"))).toHaveLength(
        1
      );

      if (process.env.POLARIS_TRACE_DIR !== undefined) {
        mkdirSync(process.env.POLARIS_TRACE_DIR, { recursive: true });
        writeFileSync(
          join(process.env.POLARIS_TRACE_DIR, "constellation-navigator-long-digest.json"),
          JSON.stringify({ version: 1, ownerHostId: HOST, batches })
        );
      }
    })
  );
});
