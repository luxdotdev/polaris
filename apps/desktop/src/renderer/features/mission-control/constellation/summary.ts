/**
 * The Lead preview's model (ADR 0141): progress and counts, IN PLAY capped at four, GROUPS at
 * three, and the pending question. Its size is bounded whatever the Constellation's.
 */
import type { TaskState } from "@polaris/protocol";
import type { Bucket, ConstellationView, TaskRow } from "../../constellation/model/index.ts";
import { userQuestions } from "../../constellation/model/questions.ts";
import {
  IN_PLAY_CAP,
  IN_PLAY_ORDER,
  type InPlayOverflow,
  type InPlayState,
  type InPlayTask,
  type LeadProgress,
  type LeadSummary,
  type PendingQuestion,
} from "../model/types.ts";
import { cappedGroups } from "./groups.ts";
import { attentionRank, countedTasks, NO_SESSIONS, railOf, type Sessions } from "./rail.ts";

export const EMPTY_LEAD_SUMMARY: LeadSummary = {
  progress: { total: 0, accepted: 0, byState: {}, needsYou: 0 },
  inPlay: [],
  inPlayOverflow: { "needs-you": 0, review: 0, blocked: 0, working: 0 },
  groups: [],
  groupsOverflow: { groups: 0, done: 0 },
  pendingQuestion: null,
};

const PLAY: Readonly<Record<Bucket, InPlayState | null>> = {
  "needs-you": "needs-you",
  review: "review",
  blocked: "blocked",
  working: "working",
  done: null,
  waiting: null,
  ended: null,
};

/** IN PLAY's state for a Task, by the tab's bucket; null for waiting, done and ended. */
export const inPlayStateOf = (row: TaskRow): InPlayState | null => PLAY[row.look.bucket];

export const progressOf = (rows: ReadonlyArray<TaskRow>): LeadProgress => {
  const byState: Partial<Record<TaskState, number>> = {};

  for (const row of rows) byState[row.projection.state] = (byState[row.projection.state] ?? 0) + 1;

  return {
    total: rows.length,
    accepted: byState.done ?? 0,
    byState,
    needsYou: rows.filter((r) => r.look.bucket === "needs-you").length,
  };
};

const ORDER = new Map<InPlayState, number>(IN_PLAY_ORDER.map((s, i) => [s, i]));

interface Playing {
  readonly row: TaskRow;
  readonly state: InPlayState;
}

const byPlay = (a: Playing, b: Playing) =>
  (ORDER.get(a.state) ?? 0) - (ORDER.get(b.state) ?? 0) ||
  attentionRank(a.row) - attentionRank(b.row);

const inPlayOf = (rows: ReadonlyArray<TaskRow>) => {
  const playing = rows
    .flatMap((row) => {
      const state = inPlayStateOf(row);

      return state === null ? [] : [{ row, state }];
    })
    .toSorted(byPlay);

  const overflow: Record<InPlayState, number> = {
    "needs-you": 0,
    review: 0,
    blocked: 0,
    working: 0,
  };

  for (const { state } of playing.slice(IN_PLAY_CAP)) overflow[state] += 1;

  const shown = playing.slice(0, IN_PLAY_CAP).map(({ row, state }): InPlayTask => ({
    taskId: row.task.id,
    title: row.task.title,
    state,
    sessionId: row.attempt?.sessionId ?? null,
  }));

  return { shown, overflow: overflow satisfies InPlayOverflow };
};

/** The oldest question waiting on the user, with the worker that asked it. */
export const pendingQuestionOf = (view: ConstellationView): PendingQuestion | null => {
  const c = view.constellation;
  const first = userQuestions(c)[0];
  const asker = c.attempts.find((a) => a.id === first?.attemptId);

  return first === undefined || asker === undefined
    ? null
    : { taskId: asker.taskId, sessionId: asker.sessionId, text: first.question.text };
};

/** The Lead preview; `sessions` (the Lead's Host's) adds the approvals its workers wait on. */
export const leadSummary = (view: ConstellationView, sessions: Sessions = NO_SESSIONS) =>
  leadSummaryOf(view, countedTasks(railOf(view, sessions)));

/** The summary from rows already built, so a caller holding the rail doesn't build it twice. */
export const leadSummaryOf = (
  view: ConstellationView,
  rows: ReadonlyArray<TaskRow>
): LeadSummary => {
  if (rows.length === 0) return { ...EMPTY_LEAD_SUMMARY, pendingQuestion: pendingQuestionOf(view) };
  const play = inPlayOf(rows);
  const groups = cappedGroups(view.constellation, rows);

  return {
    progress: progressOf(rows),
    inPlay: play.shown,
    inPlayOverflow: play.overflow,
    groups: groups.groups,
    groupsOverflow: groups.overflow,
    pendingQuestion: pendingQuestionOf(view),
  };
};
