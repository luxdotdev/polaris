import { describe, expect, test } from "bun:test";
import { Predicate } from "effect";
import { ReviewAction, WorkerPlacement } from "@polaris/protocol";
import type { ConstellationRecord } from "../store/constellation.ts";
import { C, CID, LEAD, apply, claimed, ctx, draft, report } from "./constellation.testing.ts";
import { decideConstellation } from "./constellation.ts";

const worker = ctx({ binding: { kind: "session", sessionId: draft().sessionId } });

const accept = (record: ConstellationRecord, revision: number, head = "head") =>
  decideConstellation(
    record,
    C.Review.make({
      constellationId: CID,
      attemptId: draft().id,
      revision,
      action: ReviewAction.cases.Accept.make({ mergedHead: head, receipts: [] }),
    }),
    ctx({ binding: { kind: "session", sessionId: LEAD } })
  );

const amend = (record: ConstellationRecord, head: string) =>
  apply(
    record,
    C.WorkerClaim.make({
      constellationId: CID,
      attemptId: draft().id,
      claim: report(draft().branch, head),
    }),
    ctx({
      binding: { kind: "session", sessionId: draft().sessionId },
      claimProbe: { dirtyPaths: [], branch: draft().branch, head },
    })
  );

test("an Accept of an unchanged Claim tolerates later progress, approval and hand-up", () => {
  let record = claimed();
  const seen = record.graph.attempts[0]!.revision;

  record = apply(
    record,
    C.WorkerProgress.make({ constellationId: CID, attemptId: draft().id, note: "waiting" }),
    worker
  );
  record = apply(
    record,
    C.Review.make({
      constellationId: CID,
      attemptId: draft().id,
      revision: seen,
      action: ReviewAction.cases.Approve.make({}),
    })
  );
  record = apply(
    record,
    C.Review.make({
      constellationId: CID,
      attemptId: draft().id,
      revision: seen,
      action: ReviewAction.cases.HandUp.make({ reason: "Yours" }),
    }),
    ctx({ binding: { kind: "session", sessionId: LEAD } })
  );

  expect(record.graph.attempts[0]!.revision).toBe(seen + 3);
  expect(accept(record, seen).rejection).toBeNull();
});

const review = (record: ConstellationRecord, revision: number, action: ReviewAction) =>
  decideConstellation(
    record,
    C.Review.make({ constellationId: CID, attemptId: draft().id, revision, action }),
    ctx({
      binding: { kind: "session", sessionId: LEAD },
      attempts: [draft(draft().taskId, "retry")],
    })
  );

const actions: ReadonlyArray<[string, ReviewAction]> = [
  ["Accept", ReviewAction.cases.Accept.make({ mergedHead: "head", receipts: [] })],
  [
    "SendBack",
    ReviewAction.cases.SendBack.make({
      reason: "Fix the test",
      worker: WorkerPlacement.cases.Existing.make({ sessionId: draft().sessionId }),
    }),
  ],
  ["Stop", ReviewAction.cases.Stop.make({ reason: "Not needed" })],
  ["HandUp", ReviewAction.cases.HandUp.make({ reason: "Yours" })],
];

describe("a review naming a stale revision of an unchanged head acts at the current one", () => {
  test.each(actions)("%s", (_, action) => {
    const record = claimed();
    const current = record.graph.attempts[0]!.revision;

    for (const stale of [0, current - 1]) {
      const decision = review(record, stale, action);

      expect(decision.rejection).toBeNull();
      expect(decision.events[0]).toMatchObject({ attemptRevision: current + 1 });
    }

    expect(review(record, current + 1, action).rejection?.findings[0]?.code).toBe("E-REVISION");
  });
});

describe("a review naming a revision from before the head moved is refused", () => {
  test.each(actions)("%s", (_, action) => {
    const before = claimed();
    const seen = before.graph.attempts[0]!.revision;
    const amended = amend(before, "amended-head");
    const current = amended.graph.attempts[0]!.revision;

    const withHead = Predicate.isTagged(action, "Accept")
      ? ReviewAction.cases.Accept.make({ mergedHead: "amended-head", receipts: [] })
      : action;

    const [found] = review(amended, seen, withHead).rejection?.findings ?? [];

    expect(found).toMatchObject({
      code: "E-REVISION",
      message: `Attempt ${draft().id}'s Claim changed at revision ${current}; it now claims amended-head`,
      fix: `Its head moved from head. Review the Claim at amended-head, then retry with revision ${current}.`,
    });
    expect(review(amended, current, withHead).rejection).toBeNull();
  });
});
