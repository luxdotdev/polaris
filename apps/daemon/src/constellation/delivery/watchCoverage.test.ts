import { expect, test } from "bun:test";
import { join } from "node:path";
import { DomainEvent } from "@polaris/protocol";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { CID } from "../../engine/constellation.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { LEAD } from "../navigator/navigator.testing.ts";
import { ConstellationDelivery } from "./index.ts";
import { finish, send, wait, world } from "./testing.ts";
import { NAVIGATOR_DIGEST_CEILING_MS } from "./watch.ts";
import { advance, kickoff, leadSays, now, watches } from "./watchReview.testing.ts";

const omittedPreview = (text: string) =>
  `[log]: https://example.test/${"x".repeat(4000)}\n\n${text}`;

const endWith = Effect.fnUntraced(function* (text: string) {
  const id = yield* leadSays(text);
  yield* finish(LEAD, "completed", yield* now);
  const store = yield* EventStore;

  return (yield* store.model).sessions.get(LEAD)?.turns.find((turn) => turn.id === id);
});

test("a startup Watch renders every apparent question that it consumes", async () => {
  const dir = newTempDir("watch-signal-coverage-");
  const db = join(dir, "state.sqlite");
  const first = "Which startup option do you want?";

  const later = Array.from(
    { length: 5 },
    (_, i) => `Which option do you want for ticket ${i + 1}?`
  );

  try {
    const at = await world(db).run(
      Effect.gen(function* () {
        yield* kickoff;
        expect((yield* endWith(omittedPreview(first)))?.replyPreview).toBeNull();

        for (const question of later) {
          yield* send(LEAD, "Continue.");
          yield* endWith(question);
        }

        return yield* Clock.currentTimeMillis;
      })
    );

    const restarted = world(db);
    await restarted.run(
      Effect.gen(function* () {
        yield* TestClock.setTime(at);
        yield* (yield* ConstellationDelivery).start();
        const store = yield* EventStore;
        yield* wait(() =>
          Effect.map(
            store.model,
            (model) =>
              model.constellations.get(CID)?.watch?.signals.size === 6 ||
              watches(restarted).length > 0
          )
        );
        yield* advance(2000);
        expect(watches(restarted)).toHaveLength(1);
        const prompt = watches(restarted)[0]!.prompt;
        const messages = prompt.split("Lead messages and questions from its Turn text:\n")[1];
        const direct = messages?.split("changes since revision")[0];
        expect(direct).toContain(first);

        for (const question of later) expect(direct).toContain(question);

        expect((yield* store.model).constellations.get(CID)?.watch?.signals.size).toBe(0);
      })
    );
  } finally {
    removeTempDir(dir);
  }
});

test("a later journaled Lead end wins when an older reply is promoted at the same time", async () => {
  const dir = newTempDir("watch-equal-ends-");
  const db = join(dir, "state.sqlite");
  const newest = "Newest result from B.";

  try {
    const { at, first, second } = await world(db).run(
      Effect.gen(function* () {
        yield* kickoff;

        const first = yield* endWith(
          omittedPreview("The older profile shows that the response is decoded twice.")
        );

        expect(first?.replyPreview).toBeNull();
        yield* send(LEAD, "Check the latest result.");

        const second = yield* endWith(newest);
        expect(second?.endedAt).toBe(first?.endedAt);

        return { at: yield* Clock.currentTimeMillis, first: first!.id, second: second!.id };
      })
    );

    const restarted = world(db);
    await restarted.run(
      Effect.gen(function* () {
        yield* TestClock.setTime(at);
        yield* (yield* ConstellationDelivery).start();
        const store = yield* EventStore;
        yield* wait(() =>
          Effect.map(
            store.model,
            (model) => model.constellations.get(CID)?.watch?.pending.has(first) === true
          )
        );
        yield* advance(NAVIGATOR_DIGEST_CEILING_MS);
        expect(watches(restarted)).toHaveLength(1);
        const watch = watches(restarted)[0]!;
        expect(watch.prompt).toContain(`The Lead's last message:\n> ${newest}`);
        expect(watch.trigger).toMatchObject({ leadTurnIds: [first, second] });
      })
    );
  } finally {
    removeTempDir(dir);
  }
});

test("a backwards Host clock step does not reverse the Watch's Lead Turn order", async () => {
  const w = world();
  const newest = "Newest journal entry from B.";

  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      yield* (yield* ConstellationDelivery).start();
      const at = yield* Clock.currentTimeMillis;
      const first = yield* endWith("Older journal entry from A.");
      const steppedBack = at - 10_000;

      yield* TestClock.setTime(steppedBack);
      yield* send(LEAD, "Check the latest result.");

      const second = yield* endWith(newest);

      if (first === undefined || second === undefined)
        throw new Error("Expected both ended Lead Turns");

      const store = yield* EventStore;

      const events = yield* store.readEvents({
        after: 0,
        upTo: (yield* store.model).sequence,
        sessionId: LEAD,
        eventTypes: ["TurnEnded"],
      });

      const ends = events.flatMap(({ event }) =>
        DomainEvent.guards.TurnEnded(event) ? [event.turn] : []
      );

      expect(ends.map(({ id, endedAt }) => [id, endedAt])).toEqual([
        [first.id, new Date(at).toISOString()],
        [second.id, new Date(steppedBack).toISOString()],
      ]);

      yield* advance(NAVIGATOR_DIGEST_CEILING_MS - 1);
      expect(watches(w)).toHaveLength(0);
      yield* advance(1);
      expect(watches(w)).toHaveLength(1);
      const watch = watches(w)[0]!;

      expect(watch.prompt).toContain(`The Lead's last message:\n> ${newest}`);
      expect(watch.trigger).toMatchObject({ leadTurnIds: [first.id, second.id] });
    })
  );
});
