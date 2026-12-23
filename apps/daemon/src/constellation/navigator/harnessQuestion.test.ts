/** A quiet Lead's own Harness question reaches its Navigator while the Turn waits (ENG-1375). */
import { expect, test } from "bun:test";
import { ApprovalQuestion, ApprovalRequest, DomainEvent, RequestId } from "@polaris/protocol";
import { Effect } from "effect";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationDelivery } from "../delivery/index.ts";
import { awaitDelivery, world } from "../delivery/testing.ts";
import { advance, kickoff, now, watches } from "../delivery/watchReview.testing.ts";
import { LEAD } from "./navigator.testing.ts";

const opens = Effect.fnUntraced(function* (fields: Partial<ApprovalRequest> = {}) {
  const store = yield* EventStore;
  const turn = (yield* store.model).sessions.get(LEAD)?.turns.at(-1);

  if (turn === undefined) throw new Error("No Lead Turn");

  const request = new ApprovalRequest({
    id: RequestId.make("which-bucket"),
    sessionId: LEAD,
    turnId: turn.id,
    kind: "question",
    subagentId: null,
    title: "Which bucket?",
    detail: null,
    options: ["staging"],
    questions: [
      new ApprovalQuestion({
        header: "Bucket",
        question: "Which bucket holds the export?",
        options: [
          { label: "staging", description: null },
          { label: "production", description: null },
        ],
        multiSelect: false,
      }),
    ],
    placeholder: null,
    expiresAt: null,
    callId: null,
    openedAt: yield* now,
    ...fields,
  });

  yield* store.commit({
    commandId: null,
    decide: () => Effect.succeed([DomainEvent.cases.ApprovalRequested.make({ request })]),
  });
});

const told = (w: ReturnType<typeof world>) => watches(w).map(({ prompt }) => prompt);

test("a question the Lead's Harness opens wakes the Navigator once, with its options", async () => {
  const w = world(":memory:", { canSteer: false });
  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* opens();
      yield* awaitDelivery();
      yield* advance(2_000);

      expect(told(w)).toHaveLength(1);
      expect(told(w)[0]).toContain("Which bucket holds the export?");
      expect(told(w)[0]).toContain("- production");
      expect(told(w)[0]).toContain("only the user can answer it");
    })
  );
});

test("a question opened before the Daemon started is told at startup", async () => {
  const w = world(":memory:", { canSteer: false });
  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      yield* opens();
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* awaitDelivery();
      yield* advance(2_000);
      expect(told(w)).toHaveLength(1);
      expect(told(w)[0]).toContain("Which bucket holds the export?");
    })
  );
});

test("a request that already notifies the user is not also sent to the Navigator", async () => {
  const w = world(":memory:", { canSteer: false });
  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* opens({ kind: "command" });
      yield* awaitDelivery();
      yield* advance(2_000);
      expect(told(w)).toEqual([]);
    })
  );
});
