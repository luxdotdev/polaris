import { expect, test } from "bun:test";
import { join } from "node:path";
import { DomainEvent, MessageTarget, TurnItem, watchTriggered } from "@polaris/protocol";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { C, CID } from "../../engine/constellation.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "./index.ts";
import { finish, send, wait, world } from "./testing.ts";
import { clock, commandId, LEAD, NAV, navigated } from "./watch.testing.ts";

const say = Effect.fnUntraced(function* (texts: ReadonlyArray<string>) {
  const store = yield* EventStore;
  const turn = (yield* store.model).sessions.get(NAV)?.turns.at(-1);

  if (turn === undefined) throw new Error("No Navigator Turn");
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed(
        texts.map((text, index) =>
          DomainEvent.cases.TurnItemCompleted.make({
            sessionId: NAV,
            turnId: turn.id,
            subagentId: null,
            item: TurnItem.cases.AssistantMessage.make({
              id: `reply-${index}`,
              text,
              folded: true,
            }),
          })
        )
      ),
  });
  yield* finish(NAV, "completed", yield* clock);
});

const choices = ["A) Cedar", "B) Birch"];

const cases = [
  { name: "lettered options split across messages", texts: choices },
  { name: "numbered options", texts: ["1. Cedar\n2. Birch"] },
  { name: "inline options", texts: ["Choose (A) Cedar or (B) Birch."] },
];

test.each(cases)(
  "$name yield one internal re-ask without quoting the options",
  async ({ texts }) => {
    const w = world();
    await w.run(
      Effect.gen(function* () {
        yield* navigated;
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        yield* send(NAV, "Check on the work.");
        yield* say(texts);
        yield* wait(() =>
          Effect.succeed(
            w.turns.some((turn) => turn.sessionId === NAV && watchTriggered(turn.trigger))
          )
        );

        const watch = w.turns.find(
          (turn) => turn.sessionId === NAV && watchTriggered(turn.trigger)
        );

        expect(watch?.prompt).toContain("Re-ask the user with `message_user`");
        expect(watch?.prompt).not.toContain("Cedar");

        const store = yield* EventStore;
        expect((yield* store.model).constellations.get(CID)?.graph.openQuestions).toEqual([]);

        yield* say(texts);
        yield* TestClock.adjust(2_000);
        yield* delivery.flush();
        expect(
          w.turns.filter((turn) => turn.sessionId === NAV && watchTriggered(turn.trigger))
        ).toHaveLength(1);
      })
    );
  }
);

test("numbered status and fenced examples do not ask the Navigator to re-ask", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* send(NAV, "Check on the work.");
      yield* say(["Status\n1. Added a test\n2. Checks passed", "```text\nA) Cedar\nB) Birch\n```"]);
      yield* TestClock.adjust(2_000);
      yield* delivery.flush();
      expect(w.turns.some((turn) => turn.sessionId === NAV && watchTriggered(turn.trigger))).toBe(
        false
      );
    })
  );
});

test("startup recovers a re-ask when the Navigator ended before delivery could inspect it", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      yield* send(NAV, "Check the work.");
      yield* say(choices);
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* wait(() =>
        Effect.succeed(
          w.turns.some((turn) => turn.sessionId === NAV && watchTriggered(turn.trigger))
        )
      );
      expect(
        w.turns.find((turn) => turn.sessionId === NAV && watchTriggered(turn.trigger))?.prompt
      ).toContain("Re-ask the user with `message_user`");
    })
  );
});

test("startup recovers an older re-ask once after reopening SQLite", async () => {
  const dir = newTempDir("navigator-reask-");
  const file = join(dir, "store.sqlite");

  try {
    const at = await world(file).run(
      Effect.gen(function* () {
        yield* navigated;
        yield* send(NAV, "Check the work.");
        yield* say([choices.join("\n")]);
        yield* send(NAV, "Check the build.");
        yield* say(["The build is green."]);

        return yield* Clock.currentTimeMillis;
      })
    );

    const reopened = world(file);

    const restart = Effect.gen(function* () {
      const delivery = yield* ConstellationDelivery;
      yield* TestClock.setTime(at);
      yield* delivery.start();
      yield* TestClock.adjust(2_000);
      yield* delivery.flush();
    });

    await reopened.run(
      Effect.gen(function* () {
        yield* restart;
        expect(
          reopened.turns.filter((turn) => turn.sessionId === NAV).map((turn) => turn.trigger)
        ).toMatchObject([{ reask: true }]);
        yield* finish(NAV, "completed", yield* clock);
      })
    );

    const again = world(file);
    await again.run(restart);
    expect(again.turns.filter((turn) => turn.sessionId === NAV)).toEqual([]);
  } finally {
    removeTempDir(dir);
  }
});

test("a Watch is corrective only on the page that actually delivers the re-ask", async () => {
  const w = world(":memory:", { canSteer: false });
  const reask = "Re-ask the user with `message_user`";

  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      yield* send(NAV, "Check the work.");
      const graphs = yield* Constellations;

      for (let index = 0; index < 60; index++)
        yield* graphs.command(
          { kind: "session", sessionId: LEAD },
          commandId(),
          C.Message.make({
            constellationId: CID,
            target: MessageTarget.cases.Navigator.make({}),
            text: `Follow-up ${index}: ${"x".repeat(3_950)}`,
          })
        );

      yield* say(choices);
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();

      const pages = () =>
        w.turns.filter((turn) => turn.sessionId === NAV && watchTriggered(turn.trigger));

      yield* wait(() => Effect.succeed(pages().length === 1));
      const [first] = pages();

      expect(first?.prompt).toContain("Follow-up 0:");
      expect(first?.prompt).not.toContain(reask);
      expect(first?.trigger).not.toHaveProperty("reask", true);
      yield* finish(NAV, "completed", yield* clock);
      yield* wait(() => Effect.succeed(pages().length === 2));
      const second = pages()[1];

      expect(second?.prompt).toContain("Follow-up 59:");
      expect(second?.prompt).toContain(reask);
      expect(second?.trigger).toHaveProperty("reask", true);
    })
  );
});
