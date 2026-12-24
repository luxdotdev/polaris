/** A Teammate's answer decides a shared request for the session shared with them only (V-396). */
import { expect, test } from "bun:test";
import {
  Actor,
  ApprovalDecision,
  DataSource,
  DomainEvent,
  PersonId,
  ShareId,
  type RequestId,
} from "@polaris/protocol";
import { Effect, Layer, Predicate, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { EventStore } from "../store/EventStore.ts";
import { DataApprovalRequired } from "./approvalRequired.ts";
import { TEAMMATE_ANSWERED } from "./approvalStore.ts";
import { DataApprovals } from "./approvals.ts";
import {
  approvalLayer,
  second,
  seedDataSession,
  seedSecondSession,
  started,
} from "./approvals.testing.ts";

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

const shared = started.session.id;

const teammate = Actor.cases.Teammate.make({
  shareId: ShareId.make("share-1"),
  personId: PersonId.make("person-1"),
  name: "Rowan",
});

const owner = Actor.cases.Client.make({});

const run = <A, E>(program: Effect.Effect<A, E, DataApprovals | EventStore | Scope.Scope>) =>
  Effect.runPromise(
    Effect.scoped(Effect.andThen(Effect.andThen(seedDataSession, seedSecondSession), program)).pipe(
      Effect.provide(Layer.merge(approvalLayer(), TestClock.layer()))
    )
  );

const ask = (session = shared) =>
  Effect.gen(function* () {
    const result = yield* Effect.flip((yield* DataApprovals).require(session, remote));

    if (!Predicate.isTagged(result, "DataApprovalRequired")) throw new Error(result.message);

    return result.approvalId;
  });

const answer = (requestId: RequestId, decision: ApprovalDecision, actor: Actor) =>
  Effect.gen(function* () {
    yield* (yield* EventStore).commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.ApprovalResolved.make({
            sessionId: shared,
            requestId,
            decision,
            resolvedBy: "test",
            actor,
          }),
        ]),
    });
  });

const once = ApprovalDecision.cases.Allow.make({ remember: false });

const deny = ApprovalDecision.cases.Deny.make({ reason: "Use staging" });

test("a Teammate's Allow lets only the session shared with them read; the other is asked again", () =>
  run(
    Effect.gen(function* () {
      const approvals = yield* DataApprovals;
      const id = yield* ask();
      expect(yield* ask(second.sessionId)).toBe(id);
      yield* answer(id, once, teammate);

      expect(yield* approvals.awaitApproval(id, 0, second.sessionId)).toEqual({
        status: "expired",
        reason: TEAMMATE_ANSWERED,
      });

      const again = yield* Effect.flip(
        approvals.require(second.sessionId, remote, second.turnId, id)
      );

      expect(again).toBeInstanceOf(DataApprovalRequired);
      expect(again).not.toMatchObject({ approvalId: id });

      expect(yield* approvals.awaitApproval(id, 0, shared)).toEqual({ status: "approved" });
      yield* approvals.require(shared, remote, started.turns[0]!.id, id);
    })
  ));

test("a Teammate's Deny answers their session and leaves no rule on the Host", () =>
  run(
    Effect.gen(function* () {
      const approvals = yield* DataApprovals;
      const id = yield* ask();
      yield* ask(second.sessionId);
      yield* answer(id, deny, teammate);

      expect(yield* approvals.awaitApproval(id, 0, shared)).toEqual({
        status: "denied",
        reason: "Use staging",
      });
      expect((yield* approvals.read(remote)).access).toBe("needs-approval");
      expect(yield* approvals.awaitApproval(id, 0, second.sessionId)).toMatchObject({
        status: "expired",
      });
      expect(yield* ask(second.sessionId)).not.toBe(id);
    })
  ));

test("the owner's answer still decides for every session that joined", () =>
  run(
    Effect.gen(function* () {
      const approvals = yield* DataApprovals;
      const id = yield* ask();
      yield* ask(second.sessionId);
      yield* answer(id, deny, owner);

      expect(yield* approvals.awaitApproval(id, 0, second.sessionId)).toMatchObject({
        status: "denied",
      });
      expect((yield* approvals.read(remote)).access).toBe("denied");
    })
  ));
