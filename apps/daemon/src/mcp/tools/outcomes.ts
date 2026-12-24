import {
  ConstellationResult,
  type AnswerAction,
  type Attempt,
  type AttemptId,
  type LoopAction,
  type PlanOperation,
  type ReviewAction,
  type SessionId,
  type SetConstellationStateAction,
  type TaskId,
} from "@polaris/protocol";
import { Match } from "effect";
import { frameLine } from "../../constellation/delivery/framing.ts";
import {
  conditionText,
  leadDismissalLines,
  type ListedDismissal,
} from "../../constellation/loop/format.ts";
import { questionRef } from "../../constellation/plan.ts";
import { IDLE_NEXT } from "../../constellation/nextStep.ts";
import { isIntegrationBranch } from "../../constellation/leadCheckout.ts";
import { planFileWarnings } from "../../constellation/sharedFiles.ts";

/** The result with its summary (and, given one, its next step) restated as the call's outcome. */
export const restated = (result: ConstellationResult, summary: string, next = result.next) =>
  new ConstellationResult({
    summary,
    next,
    revision: result.revision,
    sequence: result.sequence,
    leaderless: result.leaderless,
    constellation: result.constellation,
    projections: result.projections,
    proposals: result.proposals,
  });

const short = (head: string) => head.slice(0, 9);

/** The Lead tools a `plan` start opens, named so a client that lists them late can be checked. */
export const LEAD_TOOLS = "dispatch, review, answer, message, loop, retarget and set_state";

const planOpening = (started: { readonly name: string }, navigating: boolean) =>
  navigating
    ? `Started ${started.name}; you are its Navigator.`
    : `Started ${started.name}; you lead it. Your Lead tools (${LEAD_TOOLS}) are listed now; if your client doesn't show them, reconnect its Polaris MCP server.`;

/** `plan`: each Task it added, edited or canceled, with the revision Edit and Cancel need next. */
export const planned = (
  result: ConstellationResult,
  operations: ReadonlyArray<PlanOperation>,
  started: { readonly name: string; readonly lead: SessionId } | null
) => {
  const revision = (id: TaskId) =>
    result.constellation?.tasks.find((task) => task.id === id)?.revision;

  const as = (verb: string, ids: ReadonlyArray<TaskId>) =>
    ids.length === 0
      ? []
      : [`${verb} ${ids.map((id) => `${id} (rev ${revision(id) ?? "?"})`).join(", ")}.`];

  const of = (tag: PlanOperation["_tag"]) =>
    operations.flatMap((op) =>
      op._tag !== tag
        ? []
        : [
            Match.valueTags(op, {
              Add: (o) => o.task.id,
              Edit: (o) => o.taskId,
              Cancel: (o) => o.taskId,
            }),
          ]
    );

  const changes = [
    ...as("Added", of("Add")),
    ...as("Edited", of("Edit")),
    ...as("Canceled", of("Cancel")),
  ];

  const graph = result.constellation;

  const opening =
    started === null ? [] : [planOpening(started, graph?.navigatorSessionId === started.lead)];

  const branch = graph?.leadBranch;

  const integration =
    started !== null && branch !== undefined && isIntegrationBranch(branch)
      ? [`Accepts merge into ${branch} in Polaris's integration worktree, not your checkout.`]
      : [];

  const summary = [...opening, ...integration, ...changes].join(" ") || "No Tasks changed.";
  const warnings = graph === null || changes.length === 0 ? [] : planFileWarnings(graph);

  return restated(result, [summary, ...warnings].join("\n"));
};

/** `dispatch`: the Attempts this call started, each with its session and branch. */
export const dispatched = (result: ConstellationResult, before: ReadonlySet<AttemptId>) => {
  const started = (result.constellation?.attempts ?? []).filter((a) => !before.has(a.id));

  if (started.length === 0)
    return restated(
      result,
      "No new Attempt started: no named Task was ready, or this call already dispatched them."
    );

  const lines = started.map((a) => `${a.taskId} → session ${a.sessionId} on ${a.branch}`);

  return restated(
    result,
    `Dispatched ${lines.join("; ")}.`,
    result.next.replace(IDLE_NEXT, "Workers are running; their Claims arrive as Turns.")
  );
};

const nextAttempt = (result: ConstellationResult, id: AttemptId): Attempt | undefined =>
  result.constellation?.attempts.find((a) => "ref" in a.cause && a.cause.ref === id);

/** `review`: what the review did to the Claim. */
export const reviewed = (
  result: ConstellationResult,
  task: string,
  id: AttemptId,
  action: ReviewAction
) => {
  const attempt = result.constellation?.attempts.find((a) => a.id === id);
  const branch = result.constellation?.leadBranch ?? "the lead branch";

  const summary = Match.valueTags(action, {
    Accept: (accept) => {
      const merged = attempt?.mergedHead ?? accept.mergedHead;

      const notices = (attempt?.acceptFindings ?? []).map(
        (f) => ` ${frameLine(f.message)}: ${frameLine(f.fix)}`
      );

      return `Accepted ${task} at ${short(merged)}; merged into ${branch}.${notices.join("")}`;
    },
    SendBack: () => {
      const next = nextAttempt(result, id);

      return next === undefined
        ? `Sent ${task} back.`
        : `Sent ${task} back; Attempt ${next.id} runs in session ${next.sessionId} on ${next.branch}.`;
    },
    Stop: () => `Stopped ${task}.`,
    HandUp: () => `Handed ${task}'s Claim to the user.`,
    Approve: () => `Approved ${task}'s Claim.`,
  });

  return restated(result, summary);
};

/** `answer`: which question or proposal it settled. */
export const answered = (result: ConstellationResult, task: string | null, action: AnswerAction) =>
  restated(
    result,
    Match.valueTags(action, {
      Question: (a) => `Answered question ${questionRef(a.questionId)} of ${task ?? a.attemptId}.`,
      Proposal: (a) =>
        a.accept ? `Accepted proposal ${a.proposalId}.` : `Declined proposal ${a.proposalId}.`,
    })
  );

/** `message`: who it reaches. */
export const messaged = (result: ConstellationResult, to: string) =>
  restated(result, to === "all" ? "Message queued for every worker." : `Message queued for ${to}.`);

/** `loop`: what the Loop does now. */
export const looped = (result: ConstellationResult, task: TaskId, action: LoopAction) =>
  restated(
    result,
    Match.valueTags(action, {
      End: () => `Ended Loop ${task}: it starts no more rounds.`,
      RaiseCap: (a) => `Raised Loop ${task}'s cap to ${a.cap} rounds.`,
      Tighten: (a) => `Tightened Loop ${task}: it now runs ${conditionText(a.until)}.`,
      Recheck: () => `Rechecking Loop ${task}'s exit condition.`,
      HandUp: () => `Handed Loop ${task} to the user.`,
    })
  );

/** `set_state`: the state the Constellation is in now, and what closed with it. */
export const stated = (
  result: ConstellationResult,
  action: SetConstellationStateAction,
  leadDismissed: ReadonlyArray<ListedDismissal> = []
) =>
  restated(
    result,
    Match.valueTags(action, {
      Pause: () => "Paused; Resume continues it.",
      Resume: () => "Resumed.",
      Complete: () =>
        [
          "Completed. plan with start { name } begins the next Constellation.",
          ...leadDismissalLines(leadDismissed),
        ].join("\n"),
      Archive: () => "Archived; every worker's tools are closed.",
      HandOver: () =>
        `Handed over to session ${result.constellation?.leadSessionId ?? "a new Lead"}; your Lead tools close.`,
    })
  );

/** A result that completed the Constellation, however: its Lead's dismissals follow (ADR 0146). */
export const withLeadDismissals = (
  result: ConstellationResult,
  leadDismissed: ReadonlyArray<ListedDismissal>
) =>
  leadDismissed.length === 0
    ? result
    : restated(result, [result.summary, ...leadDismissalLines(leadDismissed)].join("\n"));
