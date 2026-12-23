import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  ConstellationNotification,
  ConstellationQuestion,
  DomainEvent,
  encodeJsonFrame,
  HostStreamItem,
  LEAD_QUESTION_ATTEMPT_ID,
  MessageTarget,
  NotificationItem,
  SetConstellationStateAction,
  watchTriggered,
} from "@polaris/protocol";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { C, CID, HOST } from "../../engine/constellation.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { commandId, NAV, navigator } from "../navigator/navigator.testing.ts";
import { ConstellationOwner } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "./index.ts";
import { finish, send, signal, world } from "./testing.ts";
import { advance, kickoff, lead, message, now, user, watches } from "./watchReview.testing.ts";
import { pendingUserQuestions } from "./watch.ts";
import { deliverWatch } from "./watchTurn.ts";

const ask = (id: string, text: string) =>
  Effect.flatMap(Constellations, (graphs) =>
    graphs.command(
      lead,
      commandId(id),
      C.LeadAsk.make({ constellationId: CID, text, blocking: true })
    )
  );

test("a typed question that does not fit stays pending until a Watch renders it whole", async () => {
  const w = world(":memory:", { canSteer: false });
  const decision = "Should we enable the irreversible migration?";
  const first = `${"a".repeat(35_000)} ${decision} ${"b".repeat(35_000)} Keep the answer scoped to today.`;
  const second = `${"b".repeat(70_000)} Is the second migration ready?`;

  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      yield* ask("first-question", first);
      yield* ask("second-question", second);
      const store = yield* EventStore;
      yield* (yield* ConstellationDelivery).start();
      yield* advance(0);
      const record = (yield* store.model).constellations.get(CID);

      if (record === undefined) throw new Error("Missing Constellation");

      expect(pendingUserQuestions(record).map(({ question }) => question.id)).toEqual(["q2"]);
      expect(watches(w)[0]?.prompt.includes(first)).toBe(true);
      expect(watches(w)[0]?.prompt.includes(second)).toBe(false);
      yield* finish(NAV, "completed", yield* now);
      yield* advance(0);
      expect(watches(w)).toHaveLength(2);
      expect(watches(w)[1]?.prompt.includes(second)).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(watches(w)[1]?.prompt))).toBeLessThanOrEqual(
        128 * 1024
      );
    })
  );
});

test("a question too large for an empty Watch does not block the next question", async () => {
  const w = world(":memory:", { canSteer: false });
  const head = "Start of the rollout context. ";
  const tail = " Should we proceed with the migration?";
  const oversized = `${head}${"a".repeat(200 * 1024 - head.length - tail.length)}${tail}`;
  const next = "Which backup should we use?";

  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      yield* ask("oversized-question", oversized);
      yield* ask("normal-question", next);
      const store = yield* EventStore;
      yield* (yield* ConstellationDelivery).start();
      yield* advance(0);
      expect(watches(w)).toHaveLength(1);
      const first = watches(w)[0]!.prompt;

      expect(first).toMatch(
        /questionId q1, blocking\):\n> Start of the rollout context\. a+…\n> \n> a+ Should we proceed with the migration\? \[Question text truncated\]\n/
      );
      yield* finish(NAV, "completed", yield* now);
      yield* advance(0);
      const pages = watches(w);

      expect(pages.length).toBeLessThanOrEqual(2);
      expect(pages.some(({ prompt }) => prompt.includes(next))).toBe(true);

      for (const { prompt } of pages)
        expect(Buffer.byteLength(JSON.stringify(prompt))).toBeLessThanOrEqual(128 * 1024);

      const record = (yield* store.model).constellations.get(CID);

      if (record === undefined) throw new Error("Missing Constellation");

      expect(pendingUserQuestions(record)).toEqual([]);
    })
  );
});

test("a legacy question id larger than a page does not block the next question", async () => {
  const w = world(":memory:", { canSteer: false });

  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      const store = yield* EventStore;

      const question = (id: string, text: string, revision: number) =>
        DomainEvent.cases.NotificationQueued.make({
          constellationId: CID,
          revision,
          notification: new ConstellationNotification({
            id: `legacy-${revision}`,
            item: NotificationItem.cases.Question.make({
              attemptId: LEAD_QUESTION_ATTEMPT_ID,
              question: new ConstellationQuestion({ id, text, to: "user", blocking: true }),
              routedTo: "navigator",
            }),
            queuedAt: "2026-10-01T00:00:00Z",
          }),
        });

      const base = (yield* store.model).constellations.get(CID)!.graph.revision;
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            question("x".repeat(140_000), "Which legacy window?", base + 1),
            question("next", "Which backup should we use?", base + 2),
          ]),
      });
      yield* (yield* ConstellationDelivery).start();
      yield* advance(0);
      expect(watches(w)[0]?.prompt).toContain("Which legacy window?");
      yield* finish(NAV, "completed", yield* now);
      yield* advance(0);
      expect(watches(w)).toHaveLength(2);
      expect(watches(w)[1]?.prompt).toContain("Which backup should we use?");
      expect(pendingUserQuestions((yield* store.model).constellations.get(CID)!)).toEqual([]);
    })
  );
});

test("an oversized open context question does not hide a later escalation", async () => {
  const w = world(":memory:", { canSteer: false });
  const first = `First question context ${"a".repeat(200 * 1024)} Which migration window?`;
  const second = "Which backup should we retain?";

  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      yield* ask("context-first", first);
      yield* ask("context-second", second);
      yield* (yield* ConstellationDelivery).start();
      yield* advance(0);
      expect(watches(w)).toHaveLength(1);
      expect(watches(w)[0]?.prompt).toContain("Which migration window?");
      expect(watches(w)[0]?.prompt).toContain(second);
      yield* finish(NAV, "completed", yield* now);
      yield* (yield* Constellations).command(
        navigator,
        commandId("escalate-second"),
        C.Escalate.make({
          constellationId: CID,
          attemptId: LEAD_QUESTION_ATTEMPT_ID,
          questionId: "q2",
        })
      );
      yield* advance(2000);
      expect(watches(w)).toHaveLength(2);
      const context = watches(w)[1]!.prompt;

      expect(context).toMatch(
        /questionId q1, blocking\):\n> First question context a+…\n> \n> a+ Which migration window\?\n/
      );
      expect(context).toContain(
        `questionId q2, blocking, escalated: only the user answers): ${second}`
      );
      expect(Buffer.byteLength(JSON.stringify(context))).toBeLessThanOrEqual(128 * 1024);
    })
  );
});

test("a Watch receipts only the bounded page of signals it renders", async () => {
  const w = world(":memory:", { canSteer: false });
  const labels = Array.from({ length: 24 }, (_, index) => `Budget item ${index}:`);

  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      const store = yield* EventStore;
      const target = MessageTarget.cases.Navigator.make({});

      for (const label of labels) yield* message(lead, target, `${label}${'\n茶"'.repeat(1_300)}`);

      const question = "Which delivery option should we use?";
      yield* (yield* Constellations).command(
        lead,
        commandId("budget-question"),
        C.LeadAsk.make({ constellationId: CID, text: question, blocking: true })
      );
      yield* (yield* ConstellationDelivery).start();
      yield* advance(2000);
      const received: string[] = [];

      for (let i = 0; i < labels.length; i++) {
        const watch = watches(w)[i];

        if (watch === undefined) break;

        expect(Buffer.byteLength(JSON.stringify(watch.prompt))).toBeLessThanOrEqual(128 * 1024);

        const lines =
          watch.prompt.split("Lead messages and questions from its Turn text:\n")[1] ?? "";

        received.push(
          ...Array.from(lines.matchAll(/^> Budget item \d+:/gm), ([label]) => label.slice(2))
        );

        const model = yield* store.model;

        const events = yield* store.readEvents({
          after: 0,
          upTo: model.sequence,
          sessionId: NAV,
          eventTypes: ["TurnStarted"],
        });

        const envelope = events.find(
          ({ event }) => DomainEvent.guards.TurnStarted(event) && event.turn.id === watch.id
        );

        if (envelope === undefined) throw new Error("Missing committed Watch Turn");

        const frame = encodeJsonFrame(
          JSON.stringify(HostStreamItem.cases.Event.make({ envelope }))
        );

        expect(frame.length).toBeGreaterThan(0);

        const owed = model.constellations.get(CID)?.watch?.signals;
        expect([...(owed?.values() ?? [])].map(({ text }) => text?.split(":")[0] + ":")).toEqual(
          labels.slice(received.length)
        );

        if (i === 0) {
          expect(owed?.size).toBeGreaterThan(0);
          expect(watch.prompt).toContain(question);
          expect(watch.prompt.indexOf(question)).toBeLessThan(watch.prompt.indexOf(labels[0]!));
        }

        yield* finish(NAV, "completed", yield* now);
        yield* advance(2000);
      }

      expect(watches(w).length).toBeGreaterThan(1);
      expect(received).toEqual(labels);
    })
  );
});

test("a released Navigator still owes its final Watch after reopening with a partial receipt", async () => {
  const dir = newTempDir("watch-paged-release-");
  const db = join(dir, "state.sqlite");
  const w = world(db);

  try {
    const at = await w.run(
      Effect.gen(function* () {
        yield* kickoff;
        const graphs = yield* Constellations;
        yield* graphs.command(
          user,
          commandId("resume"),
          C.SetState.make({
            constellationId: CID,
            action: SetConstellationStateAction.cases.Resume.make({}),
          })
        );
        const target = MessageTarget.cases.Navigator.make({});

        for (let i = 0; i < 24; i++)
          yield* message(lead, target, `Released item ${i}: ${'茶"'.repeat(1_400)}`);

        yield* graphs.command(
          user,
          commandId("complete"),
          C.SetState.make({
            constellationId: CID,
            action: SetConstellationStateAction.cases.Complete.make({}),
          })
        );
        yield* (yield* ConstellationDelivery).start();
        yield* advance(0);
        expect(watches(w)).toHaveLength(1);
        expect(watches(w)[0]?.prompt).not.toContain("Call notify exactly once");
        expect(watches(w)[0]?.prompt).toContain("Released item 0:");

        return yield* Clock.currentTimeMillis;
      })
    );

    const restarted = world(db);
    await restarted.run(
      Effect.gen(function* () {
        yield* TestClock.setTime(at);
        yield* finish(NAV, "completed", yield* now);
        yield* (yield* ConstellationDelivery).start();
        yield* advance(0);
        expect(watches(restarted)).toHaveLength(1);
        const watch = watches(restarted)[0]!;

        expect(watchTriggered(watch.trigger) && watch.trigger.final).toBe(true);
        expect(watch.prompt).toContain("Released item 23:");
        expect(watch.prompt).not.toContain("Released item 0:");
        const store = yield* EventStore;
        expect((yield* store.model).constellations.get(CID)?.watch).toBeNull();
      })
    );
  } finally {
    removeTempDir(dir);
  }
});

test("a steer receipts its rendered signal page and leaves the remainder owed", async () => {
  const w = world();

  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      yield* send(NAV, "Keep working.");
      yield* signal(NAV, { type: "harness.opened" });
      const target = MessageTarget.cases.Navigator.make({});
      const labels = Array.from({ length: 24 }, (_, i) => `Steer item ${i}:`);

      for (const label of labels) yield* message(lead, target, `${label} ${'茶"'.repeat(1_400)}`);

      yield* TestClock.adjust(2000);

      const deliver = deliverWatch(CID, undefined).pipe(
        Effect.provideService(ConstellationOwner, HOST)
      );

      yield* deliver;
      expect(w.steers).toHaveLength(1);

      const included = Array.from(w.steers[0]!.matchAll(/^> Steer item \d+:/gm), ([label]) =>
        label.slice(2)
      );

      const store = yield* EventStore;
      const owed = (yield* store.model).constellations.get(CID)?.watch?.signals;

      expect(included.length).toBeGreaterThan(0);
      expect(owed?.size).toBeGreaterThan(0);
      expect([...(owed?.values() ?? [])].map(({ text }) => text?.split(":")[0] + ":")).toEqual(
        labels.slice(included.length)
      );
      yield* deliver;
      expect(w.steers).toHaveLength(2);
      expect(w.steers[1]).not.toContain(labels[0]!);
      expect(w.steers[1]).toContain(labels.at(-1));
      expect((yield* store.model).constellations.get(CID)?.watch?.signals.size).toBe(0);
    })
  );
});
