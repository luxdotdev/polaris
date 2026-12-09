import { expect, test } from "bun:test";
import { DomainEvent, TurnItem, watchTriggered } from "@polaris/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { CID } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationDelivery } from "./index.ts";
import { finish, send, wait, world } from "./testing.ts";
import { clock, NAV, navigated } from "./watch.testing.ts";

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
