import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  AttemptId,
  DomainEvent,
  MessageTarget,
  PlanOperation,
  ReviewAction,
  TurnItem,
  WorkerPlacement,
  watchTriggered,
} from "@polaris/protocol";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { A, C, CID, report, task } from "../../engine/constellation.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { commandId, LEAD, NAV, navigator, seed, start } from "../navigator/navigator.testing.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "./index.ts";
import { finish, send, session, wait, world, WORKER } from "./testing.ts";
import { NAVIGATOR_DIGEST_CEILING_MS } from "./watch.ts";

const lead = { kind: "session" as const, sessionId: LEAD };

const user = { kind: "user" as const };

const now = Clock.currentTimeMillis.pipe(Effect.map((ms) => new Date(ms).toISOString()));

const kickoff = Effect.gen(function* () {
  yield* TestClock.setTime(Date.now());
  yield* seed;
  yield* (yield* Constellations).command(navigator, commandId("start"), start());
});

const plan = (by: typeof lead | typeof user) =>
  Effect.flatMap(Constellations, (graphs) =>
    graphs.command(
      by,
      commandId("plan"),
      C.Plan.make({
        constellationId: CID,
        operations: [PlanOperation.cases.Add.make({ task: task(A) })],
      })
    )
  );

const message = (by: typeof lead | typeof navigator, target: MessageTarget, text: string) =>
  Effect.flatMap(Constellations, (graphs) =>
    graphs.command(by, commandId(text), C.Message.make({ constellationId: CID, target, text }))
  );

const leadSays = Effect.fnUntraced(function* (text: string) {
  const store = yield* EventStore;
  const turn = (yield* store.model).sessions.get(LEAD)?.turns.find((t) => t.status === "working");

  if (turn === undefined) throw new Error("No working Lead Turn");
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: LEAD,
          turnId: turn.id,
          subagentId: null,
          item: TurnItem.cases.AssistantMessage.make({ id: "lead-reply", text }),
        }),
      ]),
  });

  return turn.id;
});

const watches = (w: ReturnType<typeof world>) =>
  w.turns.filter((turn) => turn.sessionId === NAV && watchTriggered(turn.trigger));

const advance = Effect.fnUntraced(function* (ms: number) {
  const delivery = yield* ConstellationDelivery;
  yield* delivery.flush();
  yield* TestClock.adjust(ms);
  yield* delivery.flush();
});

const longQuestion = `[log]: https://example.test/${"x".repeat(4000)}\n\nWhich option do you want?`;

const endWithQuestion = Effect.gen(function* () {
  const turnId = yield* leadSays(longQuestion);
  yield* finish(LEAD, "completed", yield* now);
  const store = yield* EventStore;
  expect(
    (yield* store.model).sessions.get(LEAD)?.turns.find((t) => t.id === turnId)?.replyPreview
  ).toBeNull();

  return yield* Clock.currentTimeMillis;
});

const expectQuestion = (w: ReturnType<typeof world>) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    yield* wait(() =>
      Effect.map(store.model, (model) => {
        const record = model.constellations.get(CID);

        return (record?.watch?.signals.size ?? 0) > 0 || watches(w).length > 0;
      })
    );
    yield* advance(2000);
    expect(watches(w).map((t) => t.trigger)).toMatchObject([{ leadTurnIds: [] }]);
    expect(watches(w)[0]?.prompt).toContain("Which option do you want?");
    expect(
      w.turns.filter((t) => t.sessionId === LEAD && t.prompt.includes("Re-ask the user with `ask`"))
    ).toHaveLength(1);
  });

test("an apparent question with no reply preview still wakes and prompts the Lead to re-ask", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      yield* (yield* ConstellationDelivery).start();
      yield* endWithQuestion;
      yield* expectQuestion(w);
    })
  );
});

test("startup checks an apparent question whose Lead Turn ended with no preview", async () => {
  const dir = newTempDir("watch-question-");
  const db = join(dir, "state.sqlite");

  try {
    const at = await world(db).run(
      Effect.gen(function* () {
        yield* kickoff;

        return yield* endWithQuestion;
      })
    );

    const restarted = world(db);
    await restarted.run(
      Effect.gen(function* () {
        yield* TestClock.setTime(at);
        yield* (yield* ConstellationDelivery).start();
        yield* expectQuestion(restarted);
      })
    );
  } finally {
    removeTempDir(dir);
  }
});

test("a fresh Lead's own plan status rides a real wake instead of setting the ceiling", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      yield* plan(lead);
      yield* (yield* ConstellationDelivery).start();
      const turnId = yield* leadSays("I added the work to the plan.");
      yield* finish(LEAD, "completed", yield* now);
      yield* advance(NAVIGATOR_DIGEST_CEILING_MS);
      expect(watches(w)).toHaveLength(0);

      yield* message(lead, MessageTarget.cases.Navigator.make({}), "Review the new plan.");
      yield* advance(2000);
      expect(watches(w).map((t) => t.trigger)).toMatchObject([{ leadTurnIds: [turnId] }]);
      expect(watches(w)[0]?.prompt).toContain("I added the work to the plan.");
    })
  );
});

test.each(["Add", "Edit"] as const)(
  "a user Plan %s gives a silent Lead Turn the routine ceiling",
  async (op) => {
    const w = world();
    await w.run(
      Effect.gen(function* () {
        yield* kickoff;
        const graphs = yield* Constellations;

        if (op === "Add") yield* plan(user);
        else {
          yield* plan(lead);
          const store = yield* EventStore;
          const declared = (yield* store.model).constellations.get(CID)?.graph.tasks[0];

          if (declared === undefined) throw new Error("No Task to edit");
          yield* graphs.command(
            user,
            commandId("edit"),
            C.Plan.make({
              constellationId: CID,
              operations: [
                PlanOperation.cases.Edit.make({
                  taskId: A,
                  revision: declared.revision,
                  task: { title: "User revised the plan" },
                }),
              ],
            })
          );
        }

        yield* (yield* ConstellationDelivery).start();
        yield* finish(LEAD, "completed", yield* now);
        yield* advance(NAVIGATOR_DIGEST_CEILING_MS - 1);
        expect(watches(w)).toHaveLength(0);
        yield* advance(1);
        expect(watches(w)).toHaveLength(1);
      })
    );
  }
);

test("a queued Navigator input does not add an unrelated silent end to a Watch", async () => {
  const w = world(":memory:", { canSteer: false });
  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      yield* message(navigator, MessageTarget.cases.Lead.make({}), "Check this alternative.");
      const store = yield* EventStore;
      const first = (yield* store.model).sessions.get(LEAD)?.turns[0];
      yield* finish(LEAD, "completed", yield* now);
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* wait(() =>
        Effect.map(
          store.model,
          (model) =>
            model.sessions
              .get(LEAD)
              ?.turns.some((t) => t.id !== first?.id && t.status === "working") === true
        )
      );

      const receipts = yield* store.readConstellationEvents({
        constellationId: CID,
        after: 0,
        upTo: Number.MAX_SAFE_INTEGER,
      });

      const delivered = receipts
        .map((e) => e.event)
        .find((event) => DomainEvent.guards.WorkerInputDelivered(event));

      expect(delivered?.turnId).toBeDefined();
      expect(delivered?.turnId).not.toBe(first?.id);

      yield* message(lead, MessageTarget.cases.Navigator.make({}), "Consider progress so far.");
      yield* advance(2000);
      expect(watches(w).map((t) => t.trigger)).toMatchObject([{ leadTurnIds: [] }]);
    })
  );
});

test("a user accepting a caught-up Claim gives a silent Lead Turn the routine ceiling", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      yield* plan(lead);
      const store = yield* EventStore;
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([DomainEvent.cases.SessionCreated.make({ session: session(WORKER) })]),
      });
      const graphs = yield* Constellations;
      yield* graphs.command(
        lead,
        commandId("dispatch"),
        C.Dispatch.make({
          constellationId: CID,
          tasks: [
            { taskId: A, worker: WorkerPlacement.cases.Existing.make({ sessionId: WORKER }) },
          ],
        })
      );
      const attemptId = AttemptId.make("a1");
      yield* graphs.command(
        { kind: "session", sessionId: WORKER },
        commandId("claim"),
        C.WorkerClaim.make({
          constellationId: CID,
          attemptId,
          claim: report(),
        })
      );
      yield* (yield* ConstellationDelivery).start();
      yield* finish(LEAD, "completed", yield* now);
      yield* message(lead, MessageTarget.cases.Navigator.make({}), "The Claim is in review.");
      yield* advance(2000);
      expect(watches(w)).toHaveLength(1);
      yield* finish(NAV, "completed", yield* now);

      if (!(yield* store.model).sessions.get(LEAD)?.turns.some((t) => t.status === "working"))
        yield* send(LEAD, "Check the Claim.");
      const attempt = (yield* store.model).constellations.get(CID)?.graph.attempts[0];

      if (attempt === undefined) throw new Error("No Claim to accept");
      yield* graphs.command(
        user,
        commandId("accept"),
        C.Review.make({
          constellationId: CID,
          attemptId,
          revision: attempt.revision,
          action: ReviewAction.cases.Accept.make({ mergedHead: "head", receipts: [] }),
        })
      );
      expect((yield* store.model).constellations.get(CID)?.graph.attempts[0]?.state).toBe(
        "accepted"
      );
      yield* finish(LEAD, "completed", yield* now);
      yield* advance(NAVIGATOR_DIGEST_CEILING_MS - 1);
      expect(watches(w)).toHaveLength(1);
      yield* advance(1);
      expect(watches(w)).toHaveLength(2);
    })
  );
});
