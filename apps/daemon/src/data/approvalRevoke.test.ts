import { expect, test } from "bun:test";
import { ApprovalDecision, DataSource, type RequestId } from "@polaris/protocol";
import { Effect, Fiber, Layer, Predicate, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { DataApprovalRequired } from "./approvalRequired.ts";
import { DataApprovals } from "./approvals.ts";
import { approvalLayer, seedDataSession, started, startWaiting } from "./approvals.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { decideSession } from "../engine/session.ts";

const remote = new DataSource({
  id: "remote",
  name: "remote",
  engine: "postgres",
  host: "db.example",
  port: 5432,
  database: "app",
  user: "reader",
  locality: "remote",
  foundIn: { kind: "manual" },
  access: "needs-approval",
  writes: "off",
  label: { text: "", colour: "none" },
  reachable: true,
});

/** On a test clock: no approval wait runs out because the machine was slow. */
const run = <A, E>(program: Effect.Effect<A, E, DataApprovals | EventStore | Scope.Scope>) =>
  Effect.runPromise(
    Effect.scoped(program).pipe(Effect.provide(Layer.merge(approvalLayer(), TestClock.layer())))
  );

const request = Effect.gen(function* () {
  const approvals = yield* DataApprovals;
  const result = yield* Effect.flip(approvals.require(started.session.id, remote));

  if (!Predicate.isTagged(result, "DataApprovalRequired")) throw new Error(result.message);

  return result.approvalId;
});

/** The Allow the Host would decide for `id` now: an auto answer is never remembered. */
const allowNow = (id: RequestId, remember: boolean) =>
  Effect.gen(function* () {
    const model = yield* (yield* EventStore).model;

    return decideSession(model.sessions.get(started.session.id), {
      type: "approval.respond",
      requestId: id,
      decision: ApprovalDecision.cases.Allow.make({ remember, dataScope: "target" }),
      resolvedBy: "test",
    }).events;
  });

const commit = (events: Effect.Success<ReturnType<typeof allowNow>>) =>
  Effect.gen(function* () {
    yield* (yield* EventStore).commit({ commandId: null, decide: () => Effect.succeed(events) });
  });

test("a revoke withdraws the requests it covers: a late Allow for one is refused (V-380, V-383)", () =>
  run(
    Effect.gen(function* () {
      yield* seedDataSession;
      const approvals = yield* DataApprovals;
      const id = yield* request;
      const wait = yield* startWaiting(approvals.awaitApproval(id, 1000));

      yield* approvals.change(remote, undefined, true);

      expect(yield* Fiber.join(wait)).toMatchObject({ status: "denied" });
      const store = yield* EventStore;
      expect((yield* store.model).sessions.get(started.session.id)!.pending.size).toBe(0);
      // The Approve's ack came late; the answer sent for the user now finds nothing to allow.
      expect((yield* allowNow(id, false)).some(Predicate.isTagged("ApprovalResolved"))).toBe(false);
      expect(
        yield* Effect.flip(approvals.require(started.session.id, remote, started.turns[0]!.id, id))
      ).toBeInstanceOf(DataApprovalRequired);
      expect((yield* approvals.read(remote)).access).toBe("needs-approval");
    })
  ));

for (const remember of [false, true])
  test(`an Allow${remember ? " remembered" : ""} folded after a revoke allows nothing`, () =>
    run(
      Effect.gen(function* () {
        yield* seedDataSession;
        const approvals = yield* DataApprovals;
        const id = yield* request;
        // Decided before the revoke, committed after it: the projection orders them.
        const late = yield* allowNow(id, remember);

        yield* approvals.change(remote, undefined, true);
        yield* commit(late);

        expect(yield* approvals.awaitApproval(id, 5)).toMatchObject({ status: "denied" });
        expect((yield* approvals.read(remote)).access).toBe("needs-approval");
      })
    ));

test("an Allow before the revoke stands until the revoke", () =>
  run(
    Effect.gen(function* () {
      yield* seedDataSession;
      const approvals = yield* DataApprovals;
      const id = yield* request;

      yield* commit(yield* allowNow(id, true));
      expect(yield* approvals.awaitApproval(id, 5)).toEqual({ status: "approved" });
      expect((yield* approvals.read(remote)).access).toBe("approved");
      yield* approvals.change(remote, undefined, true);
      expect((yield* approvals.read(remote)).access).toBe("needs-approval");
    })
  ));
