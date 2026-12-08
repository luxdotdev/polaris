import { expect, test } from "bun:test";
import { CheckReceipt, Claim, HostId, SessionId, TurnId, TurnItem } from "@polaris/protocol";
import { Effect, Result, Struct } from "effect";
import { decideConstellation } from "../../engine/constellation.ts";
import { C, CID, ctx, dispatched, draft, report } from "../../engine/constellation.testing.ts";
import { claimOf, flatReceiptOf } from "./claimInput.ts";

const attempt = draft();

const caller = { kind: "session" as const, sessionId: attempt.sessionId };

const ref = {
  label: "tests",
  hostId: attempt.hostId,
  sessionId: attempt.sessionId,
  turnId: TurnId.make("t1"),
  itemId: "tests-1",
};

const claim = (receipt: typeof ref) =>
  Effect.runPromise(
    Effect.result(
      claimOf(
        {
          branch: attempt.branch,
          head: "abc1234",
          commits: [],
          summary: "Implemented the check.",
          receipts: [receipt],
        },
        { attempt: Effect.succeed(attempt), caller, draft: undefined }
      )
    )
  );

test.each([
  ["another Agent Session on this Host", { ...ref, sessionId: SessionId.make("other-worker") }],
  ["another Host", { ...ref, hostId: HostId.make("other-host") }],
] as const)("a worker's full-form Claim receipt cannot cite %s", async (_, receipt) => {
  const result = await claim(receipt);

  expect(
    Result.match(result, {
      onFailure: (error) => error.findings.map((finding) => finding.code),
      onSuccess: (claim) => claim.receipts.map((item) => item._tag),
    })
  ).toEqual(["E-RECEIPT-UNKNOWN"]);
});

test("the Constellation decider refuses a foreign receipt even when the command was recorded", () => {
  const record = dispatched();
  const foreign = { ...ref, sessionId: SessionId.make("other-worker") };
  const receipt = flatReceiptOf(foreign);

  if (!CheckReceipt.guards.Verified(receipt)) throw new Error("expected a Verified receipt");
  const claim = new Claim(Struct.assign(report(), { receipts: [receipt] }));

  const decision = decideConstellation(
    record,
    C.WorkerClaim.make({ constellationId: CID, attemptId: attempt.id, claim }),
    ctx({
      binding: caller,
      claimProbe: { dirtyPaths: [], branch: attempt.branch, head: claim.head },
      recordedChecks: [
        {
          reference: receipt.item,
          item: TurnItem.cases.CommandExecution.make({
            id: receipt.item.itemId,
            cwd: attempt.worktree,
            command: "bun test",
            output: "1 pass",
            status: "completed",
            exitCode: 0,
          }),
        },
      ],
    })
  );

  expect(decision.rejection?.findings.map((finding) => finding.code)).toEqual([
    "E-RECEIPT-UNKNOWN",
  ]);
  expect(decision.events).toEqual([]);
});
