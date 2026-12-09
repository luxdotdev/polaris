/**
 * The preview pane's model (DESIGN.md, Mission Control; MC4-C1, MC4-C2): the Lead preview built
 * on L's capped summary, and one Task's Claim for the drill-in. Bounded whatever the graph's size.
 */
import type { HarnessKind, Severity, TaskState } from "@polaris/protocol";
import type { Attention } from "../../../constellation/model/look.ts";
import { type AskedQuestion, leadQuestions } from "../../../constellation/model/questions.ts";
import {
  type AttemptData,
  type BarPart,
  type ConstellationView,
  type Facts,
  type ReceiptView,
  receiptView,
  type StripTone,
  type TaskGlyphKind,
  type TaskRow,
} from "../../../constellation/model/index.ts";
import { countedTasks, factsFrom, railOf, type Sessions } from "../../constellation/rail.ts";
import { leadSummaryOf } from "../../constellation/summary.ts";
import {
  groupsOverflowLine,
  groupTally,
  IN_PLAY_WORD,
  inPlayOverflowLine,
  loopLine,
} from "../../constellation/words.ts";
import type {
  GroupLine,
  GroupSegment,
  GroupsLine,
  InPlayTask,
  LeadSummary,
  PendingQuestion,
} from "../../model/types.ts";

/** Why a Task needs the user, by its request's kind: an approval, a question, a secret. */
export const attentionWord = (attention: Attention): string => {
  switch (attention.kind) {
    case "approval":
      return attention.secret === true ? "secret" : "approval";
    case "question":
      return "asks you";
    case "handed":
      return "handed to you";
    case "stopped":
      return "stopped";
    case "setup":
      return "setup failed";
    case "stalled":
      return "stalled";
  }
};

/** A count after the progress strip or a group's bar: "2 need you", "14 working". */
export interface Count {
  readonly tone: StripTone;
  readonly text: string;
}

const COUNT_WORD: Readonly<Record<StripTone, string>> = {
  "needs-you": "need you",
  review: "in review",
  working: "working",
  blocked: "blocked",
  accepted: "done",
  failed: "failed",
  waiting: "waiting",
};

/** The strip's order (needs you, in review, working, blocked, done); waiting is left out. */
const COUNTED: ReadonlyArray<StripTone> = ["needs-you", "review", "working", "blocked", "accepted"];

/** A group's tally: what needs attention, and failed Tasks so a finished-looking group can't hide them. */
const TALLY_TONES: ReadonlyArray<StripTone> = [
  "needs-you",
  "review",
  "working",
  "blocked",
  "failed",
];

const countsOf = (
  tally: ReadonlyMap<StripTone, number>,
  tones: ReadonlyArray<StripTone>
): ReadonlyArray<Count> =>
  tones.flatMap((tone) => {
    const n = tally.get(tone) ?? 0;

    return n === 0 ? [] : [{ tone, text: `${n} ${COUNT_WORD[tone]}` }];
  });

const SEGMENT_TONE: Readonly<Record<GroupSegment, StripTone | null>> = {
  "needs-you": "needs-you",
  review: "review",
  working: "working",
  blocked: "blocked",
  done: "accepted",
  failed: "failed",
  lost: "failed",
  waiting: "waiting",
  ready: "waiting",
  canceled: null,
};

const ORDER: ReadonlyArray<StripTone> = [
  "needs-you",
  "review",
  "working",
  "blocked",
  "accepted",
  "failed",
  "waiting",
];

const segmentTally = (line: GroupLine): ReadonlyMap<StripTone, number> => {
  const tally = new Map<StripTone, number>();

  for (const [segment, n] of Object.entries(line.segments)) {
    // SAFETY: GroupLine.segments is keyed by GroupSegment only.
    const tone = SEGMENT_TONE[segment as GroupSegment];

    if (tone !== null && n !== undefined) tally.set(tone, (tally.get(tone) ?? 0) + n);
  }

  return tally;
};

/** A group's bar in the strip's order, each part its share of the group's Tasks. */
export const groupBar = (line: GroupLine): ReadonlyArray<BarPart> => {
  const tally = segmentTally(line);

  if (line.total === 0) return [];

  return ORDER.flatMap((tone) => {
    const n = tally.get(tone) ?? 0;

    return n === 0 ? [] : [{ tone, share: n / line.total }];
  });
};

export type GroupView =
  | {
      readonly kind: "group";
      readonly id: string;
      readonly name: string;
      readonly total: number;
      readonly bar: ReadonlyArray<BarPart>;
      /** What needs attention ("2 need you · 5 working"), else "20/20 done". */
      readonly tally: ReadonlyArray<Count>;
    }
  | {
      readonly kind: "loop";
      readonly id: string;
      readonly text: string;
      readonly severity: Severity | null;
      readonly openCount: number;
    };

export const groupView = (line: GroupsLine): GroupView => {
  if (line.kind === "loop") {
    return {
      kind: "loop",
      id: line.id,
      text: loopLine(line),
      severity: line.openSeverity,
      openCount: line.openCount,
    };
  }

  const tally = countsOf(segmentTally(line), TALLY_TONES);
  const finished = line.total > 0 && line.done === line.total;

  return {
    kind: "group",
    id: line.id,
    name: line.name,
    total: line.total,
    bar: groupBar(line),
    tally:
      tally.length > 0
        ? tally
        : [{ tone: finished ? "accepted" : "waiting", text: groupTally(line) }],
  };
};

export interface InPlayView {
  readonly taskId: string;
  readonly title: string;
  readonly glyph: TaskGlyphKind;
  readonly harness: HarnessKind | null;
  /** The tab's words: "asks you", "handed to you", "in review", "blocked ← R3", "waiting". */
  readonly word: string;
  readonly needsYou: boolean;
}

/** The line's word agrees with its glyph: a worker still setting up is waiting, not working. */
const wordOf = (task: InPlayTask, row: TaskRow | undefined, glyph: TaskGlyphKind): string => {
  const attention = row?.look.attention ?? null;

  if (task.state === "needs-you" && attention !== null) return attentionWord(attention);

  if (task.state === "working" && glyph === "waiting") return COUNT_WORD.waiting;

  const on = task.state === "blocked" ? (row?.attempt?.blockedOn ?? []) : [];

  return on.length === 0 ? IN_PLAY_WORD[task.state] : `${IN_PLAY_WORD.blocked} ← ${on.join(", ")}`;
};

export const inPlayView = (task: InPlayTask, row: TaskRow | undefined): InPlayView => {
  const glyph = row?.look.glyph ?? "waiting";

  return {
    taskId: task.taskId,
    title: task.title,
    glyph,
    harness: row?.harness ?? null,
    word: wordOf(task, row, glyph),
    needsYou: task.state === "needs-you",
  };
};

/** The strip counts by IN PLAY's buckets, so its words agree with IN PLAY's overflow line. */
const BUCKET_TONE: Readonly<Record<TaskRow["look"]["bucket"], StripTone>> = {
  "needs-you": "needs-you",
  review: "review",
  working: "working",
  blocked: "blocked",
  done: "accepted",
  waiting: "waiting",
  ended: "failed",
};

export interface LeadPreview {
  readonly summary: LeadSummary;
  readonly total: number;
  /** The progress strip: one proportional bar at any size, never a segment per Task. */
  readonly strip: ReadonlyArray<BarPart>;
  readonly counts: ReadonlyArray<Count>;
  readonly inPlay: ReadonlyArray<InPlayView>;
  readonly inPlayRest: string | null;
  readonly groups: ReadonlyArray<GroupView>;
  readonly groupsRest: string | null;
  readonly question: PendingQuestion | null;
}

/** The Lead preview: at most four IN PLAY lines and three GROUPS lines, at any size. */
export const leadPreview = (view: ConstellationView, sessions: Sessions): LeadPreview => {
  const rows = countedTasks(railOf(view, sessions));
  const byId = new Map(rows.map((r) => [r.task.id, r]));
  const summary = leadSummaryOf(view, rows);
  const tally = new Map<StripTone, number>();

  for (const row of rows)
    tally.set(BUCKET_TONE[row.look.bucket], (tally.get(BUCKET_TONE[row.look.bucket]) ?? 0) + 1);

  return {
    summary,
    total: rows.length,
    strip: ORDER.flatMap((tone) => {
      const n = tally.get(tone) ?? 0;

      return n === 0 ? [] : [{ tone, share: n / rows.length }];
    }),
    counts: countsOf(tally, COUNTED),
    inPlay: summary.inPlay.map((t) => inPlayView(t, byId.get(t.taskId))),
    inPlayRest: inPlayOverflowLine(summary.inPlayOverflow),
    groups: summary.groups.map(groupView),
    groupsRest: groupsOverflowLine(summary.groupsOverflow),
    question: summary.pendingQuestion,
  };
};

// ── One Task (the drill-in) ────────────────────────────────────────────────

/** What the Task preview's actions may do: review only a Claim in review. */
export type TaskActions = "review" | "read" | "none";

export interface TaskPreview {
  readonly row: TaskRow;
  readonly attempt: AttemptData | null;
  /** "CLAIM · HANDED TO YOU", "CLAIM · IN REVIEW", "WORKING". */
  readonly kicker: string;
  /** Handed up and not yet approved: the user's to review. */
  readonly handed: boolean;
  /** The user approved the Claim; the Lead merges it. */
  readonly approved: boolean;
  /** "codex · gpt-6.2-sol · attempt 2 · 3f9c2e1" */
  readonly meta: string;
  readonly checks: ReadonlyArray<ReceiptView>;
  readonly notDone: ReadonlyArray<string>;
  readonly reason: string | null;
  /** The worker's open question to the user (mcp__polaris__ask), answered here. */
  readonly question: AskedQuestion | null;
  readonly actions: TaskActions;
}

const STATE_KICKER: Readonly<Record<TaskState, string>> = {
  waiting: "waiting",
  ready: "ready",
  working: "working",
  blocked: "blocked",
  review: "claim · in review",
  done: "claim · accepted",
  canceled: "canceled",
  lost: "lost",
  failed: "failed",
};

const kickerOf = (row: TaskRow, handed: boolean) => {
  if (handed) return "claim · handed to you";

  const attention = row.look.attention;

  if (attention !== null && attention.kind !== "handed") return attentionWord(attention);

  return STATE_KICKER[row.projection.state];
};

const actionsOf = (attempt: AttemptData | null): TaskActions => {
  if (attempt === null) return "none";

  return attempt.state === "review" && attempt.claim != null ? "review" : "read";
};

/**
 * One Task's preview; null when the graph has no such leaf Task. `facts` from the tab's hook
 * resolves Verified receipts.
 */
export const taskPreview = (
  view: ConstellationView,
  sessions: Sessions,
  taskId: string,
  facts: Facts = factsFrom(sessions, Date.now(), view)
): TaskPreview | null => {
  const rail = railOf(view, sessions);
  const row = rail.tasks.find((r) => r.task.id === taskId);

  if (row === undefined) return null;
  const { attempt } = row;
  const claim = attempt?.claim ?? null;
  const review = attempt?.state === "review";
  const approved = review && attempt.approvedByUserAt != null;
  const handed = review && !approved && attempt.handedUpAt != null;

  const meta = [
    row.actor,
    attempt === null ? null : `attempt ${row.attemptNumber}`,
    claim === null ? null : claim.head.slice(0, 7),
  ].filter((p): p is string => p !== null && p !== "");

  return {
    row,
    attempt,
    kicker: kickerOf(row, handed),
    handed,
    approved,
    meta: meta.join(" · "),
    checks: claim === null ? [] : claim.receipts.map((r) => receiptView(r, facts)),
    notDone: claim?.notDone ?? [],
    reason: handed ? (attempt?.handedUpReason ?? null) : null,
    question:
      attempt === null
        ? null
        : (leadQuestions(view.constellation).find((q) => q.attemptId === attempt.id) ?? null),
    actions: actionsOf(attempt),
  };
};
