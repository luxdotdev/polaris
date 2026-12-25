/**
 * The claim sheet's model (Paper MX-AA): one task's latest claim with its summary, checks, head
 * and branch, and its rail row so the verdict goes through the same outbox. Pure.
 */
import { type CheckReceipt, unverifiedCaption } from "@polaris/protocol";
import { Match } from "effect";
import { shortSha } from "./copy.ts";
import {
  type Check,
  type ConstellationSource,
  reportedResult,
  type TaskRow,
  taskRow,
} from "./model.ts";

export interface ClaimCheck extends Check {
  /** A short reported result ("23 pass", "clean"); longer output stays on the Host. */
  readonly detail: string | null;
}

export interface ClaimDetail {
  readonly taskId: string;
  readonly title: string;
  /** 1 for the task's first attempt. */
  readonly attempt: number;
  /** The attempt the claim is on, so its verdict is found after the claim leaves the user. */
  readonly attemptId: string;
  readonly summary: string;
  readonly checks: ReadonlyArray<ClaimCheck>;
  readonly head: string;
  readonly branch: string;
  /** The rail's row: `handed` is set while the claim waits on the user's verdict. */
  readonly row: TaskRow;
}

const DETAIL_MAX = 16;

const detailOf = ({ ran, text }: Extract<CheckReceipt, { readonly _tag: "Reported" }>) => {
  if (ran !== undefined) return unverifiedCaption(ran);

  return text.length <= DETAIL_MAX ? text : null;
};

const checkOf = (receipt: CheckReceipt): ClaimCheck =>
  Match.value(receipt).pipe(
    Match.tag("Verified", (r) => ({ label: r.label, result: "passed" as const, detail: null })),
    Match.tag("Reported", (r) => ({
      label: r.label,
      result: reportedResult(r),
      detail: detailOf(r),
    })),
    Match.exhaustive
  );

export const claimDetail = (
  source: ConstellationSource,
  taskId: string,
  now: number
): ClaimDetail | null => {
  const c = source.constellation;
  const task = c.tasks.find((t) => t.id === taskId);
  const projection = source.projections.find((p) => p.taskId === taskId);

  if (task === undefined || projection?.latestAttemptId == null) return null;
  const attempts = c.attempts.filter((a) => a.taskId === taskId);
  const index = attempts.findIndex((a) => a.id === projection.latestAttemptId);
  const attempt = attempts[index];
  const claim = attempt?.claim;
  const row = taskRow(c, task, new Map(source.projections.map((p) => [p.taskId, p])), now);

  if (attempt === undefined || claim == null || row === null) return null;

  return {
    taskId,
    title: task.title,
    attempt: index + 1,
    attemptId: attempt.id,
    summary: claim.summary,
    checks: claim.receipts.map(checkOf),
    head: shortSha(claim.head),
    branch: claim.branch,
    row,
  };
};
