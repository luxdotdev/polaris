import {
  AttemptCause,
  AttemptId,
  CheckReceipt,
  HostId,
  SessionId,
  ToolCallReference,
  TurnId,
} from "@polaris/protocol";
import { expect, test } from "bun:test";
import { claimDetail } from "./claimSheet.ts";
import { attempt, claim, constellation, projection, task } from "./stats/fixtures.testing.ts";

const NOW = Date.parse("2026-10-29T11:12:00Z");

const receipts = [
  CheckReceipt.cases.Reported.make({ label: "bun run typecheck", text: "14s", exitCode: 0 }),
  CheckReceipt.cases.Reported.make({
    label: "bun test apps/mobile/src/hosts",
    text: "23 pass, 0 fail across 4 files in 1.2s",
    exitCode: 1,
  }),
  CheckReceipt.cases.Reported.make({ label: "bun run lint", text: "clean" }),
];

/** MX-AA: B3's second attempt, handed to the user. */
const handed = (handedUpAt: string | null = "2026-10-29T11:10:00Z") => {
  const second = attempt("B3", 2, {
    state: "review",
    cause: AttemptCause.cases.SentBack.make({ ref: AttemptId.make("B3-a1") }),
    handedUpAt,
    claim: claim("4c19e2a77f", "lucas/eng-530-hosts-instrument-rows-b3", {
      receipts,
      summary: "Each host is one row with its connection state dot, round trip and route.",
    }),
  });

  return {
    constellation: constellation([task("B3")], [attempt("B3", 1, { state: "rejected" }), second]),
    projections: [projection("B3", "review", "B3-a2")],
  };
};

test("the claim sheet reads the task's latest claim as MX-AA does", () => {
  const detail = claimDetail(handed(), "B3", NOW);

  expect(detail).toMatchObject({
    taskId: "B3",
    title: "Task B3",
    attempt: 2,
    summary: "Each host is one row with its connection state dot, round trip and route.",
    head: "4c19e2a",
    branch: "lucas/eng-530-hosts-instrument-rows-b3",
  });
  // Long output stays on the Host; a failed exit code is a failed check.
  expect(detail?.checks).toEqual([
    { label: "bun run typecheck", result: "passed", detail: "14s" },
    { label: "bun test apps/mobile/src/hosts", result: "failed", detail: null },
    { label: "bun run lint", result: "reported", detail: "clean" },
  ]);
});

test("a recorded pass on earlier code is no passed check, and says what it ran on", () => {
  const stale = CheckReceipt.cases.Reported.make({
    label: "tests",
    text: "Exited 0 on earlier code",
    command: "bun test",
    exitCode: 0,
    ran: {
      by: "worker",
      code: "other",
      item: new ToolCallReference({
        hostId: HostId.make("h"),
        sessionId: SessionId.make("s"),
        turnId: TurnId.make("t"),
        itemId: "i",
      }),
    },
  });

  const source = {
    constellation: constellation(
      [task("B3")],
      [attempt("B3", 1, { state: "review", claim: claim("4c19e2a", "b3", { receipts: [stale] }) })]
    ),
    projections: [projection("B3", "review", "B3-a1")],
  };

  expect(claimDetail(source, "B3", NOW)?.checks).toEqual([
    { label: "tests", result: "reported", detail: "earlier code" },
  ]);
});

test("a task with no claim has no claim sheet", () => {
  const source = {
    constellation: constellation([task("A1")], [attempt("A1", 1)]),
    projections: [projection("A1", "working", "A1-a1")],
  };

  expect(claimDetail(source, "A1", NOW)).toBeNull();
  expect(claimDetail(source, "missing", NOW)).toBeNull();
});
