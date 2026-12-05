import { describe, expect, test } from "bun:test";
import { Claim, ReviewAction, WorkerPlacement } from "@polaris/protocol";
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

test("an Accept is refused when the reviewer saw an older Claim or none", () => {
  const before = claimed();
  const first = before.graph.attempts[0]!.revision;

  expect(accept(before, first - 1).rejection?.findings[0]?.code).toBe("E-REVISION");

  const amended = amend(before, "amended-head");
  const findings = accept(amended, first).rejection?.findings.map((f) => f.code);

  expect(findings).toContain("E-REVISION");
  expect(accept(amended, first, "amended-head").rejection?.findings[0]?.code).toBe("E-REVISION");
  expect(accept(amended, first + 1, "amended-head").rejection).toBeNull();
});

const lead = ctx({
  binding: { kind: "session", sessionId: LEAD },
  attempts: [draft(draft().taskId, "retry")],
});

const reviewOf = (
  record: ConstellationRecord,
  revision: number,
  action: ReviewAction,
  attemptId = record.graph.attempts.at(-1)!.id
) =>
  decideConstellation(
    record,
    C.Review.make({ constellationId: CID, attemptId, revision, action }),
    lead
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

/** The Claimed record after a progress note, so the Constellation moved on past the Claim. */
const claimedThenProgressed = () =>
  apply(
    claimed(),
    C.WorkerProgress.make({ constellationId: CID, attemptId: draft().id, note: "waiting" }),
    worker
  );

describe("a review naming the Constellation revision from a result since the Claim acts on it", () => {
  test.each(actions)("%s", (_, action) => {
    const record = claimedThenProgressed();
    const attempt = record.graph.attempts[0]!;
    const recorded = attempt.claimConstellationRevision!;

    expect(recorded).toBeGreaterThan(attempt.revision);

    for (const revision of [recorded, record.graph.revision]) {
      const decision = reviewOf(record, revision, action);

      expect(decision.rejection).toBeNull();
      expect(decision.events[0]).toMatchObject({ attemptRevision: attempt.revision + 1 });
    }

    expect(
      reviewOf(record, record.graph.revision + 1, action).rejection?.findings[0]
    ).toMatchObject({
      code: "E-REVISION",
      message: `Attempt ${attempt.id} is at revision ${attempt.revision}`,
    });
  });
});

const acceptHead = ReviewAction.cases.Accept.make({ mergedHead: "head", receipts: [] });

test("a Constellation revision from before the Claim is refused, naming when it was recorded", () => {
  const record = claimedThenProgressed();
  const attempt = record.graph.attempts[0]!;
  const recorded = attempt.claimConstellationRevision!;

  expect(recorded - 1).toBeGreaterThan(attempt.revision);
  expect(reviewOf(record, recorded - 1, acceptHead).rejection?.findings[0]).toMatchObject({
    code: "E-REVISION",
    fix: `Constellation revision ${recorded - 1} is from before this Claim (recorded at ${recorded}). Review the Claim at head, then retry with revision ${attempt.revision}.`,
  });
  expect(
    reviewOf(record, attempt.claimRevision! - 1, acceptHead).rejection?.findings[0]?.code
  ).toBe("E-REVISION");
});

test("a replacement Attempt claiming the same head needs a revision from after its own Claim", () => {
  const first = claimedThenProgressed();
  const seen = first.graph.revision;

  const sentBack = apply(
    first,
    C.Review.make({
      constellationId: CID,
      attemptId: draft().id,
      revision: seen,
      action: actions[1]![1],
    }),
    lead
  );

  const replacement = claimed(
    sentBack,
    new Claim({
      branch: "polaris/A",
      head: "head",
      commits: ["head"],
      receipts: [],
      notDone: [],
      followups: [],
      questions: [],
      outsideArea: [],
      decisions: ["head stands: the send-back asked only for a reply"],
      summary: "Replied without changing the code.",
    })
  );

  const retry = replacement.graph.attempts.at(-1)!;

  expect(retry.id).not.toBe(draft().id);
  expect(seen).toBeGreaterThan(retry.revision);

  const [found] = reviewOf(replacement, seen, acceptHead).rejection?.findings ?? [];

  expect(found?.code).toBe("E-REVISION");
  expect(found?.fix).toContain(
    `is from before this Claim (recorded at ${retry.claimConstellationRevision})`
  );
  expect(reviewOf(replacement, replacement.graph.revision, acceptHead).rejection).toBeNull();
});

test("a re-claim makes every revision from before it stale, naming the head it replaced", () => {
  const before = claimedThenProgressed();
  const amended = amend(before, "amended-head");
  const attempt = amended.graph.attempts[0]!;
  const withHead = ReviewAction.cases.Accept.make({ mergedHead: "amended-head", receipts: [] });

  for (const stale of [before.graph.revision, attempt.claimRevision! - 1]) {
    expect(reviewOf(amended, stale, withHead).rejection?.findings[0]).toMatchObject({
      code: "E-REVISION",
      fix: `Its head moved from head. Review the Claim at amended-head, then retry with revision ${attempt.revision}.`,
    });
  }

  expect(reviewOf(amended, amended.graph.revision, withHead).rejection).toBeNull();
});
