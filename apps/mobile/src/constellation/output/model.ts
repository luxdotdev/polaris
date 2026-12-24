/**
 * The Output's Constellation tab (DESIGN.md, Mobile redesign mockups MR-3a–3c), a port of the
 * Desktop App's tab: the header ("led by this session · running"), the progress strip, the next
 * thing that needs you, and the rail rows with loops and gates. Pure; `ConstellationTab` draws it.
 */
import { AttemptCause, type Constellation, type HarnessKind } from "@polaris/protocol";
import { Match } from "effect";
import { elapsed, idRanges, shortSha } from "../copy.ts";
import {
  type Check,
  type ConstellationSource,
  constellationView,
  type GroupRow,
  type RailRow,
  type TaskRow,
  taskRow,
  type Tone,
} from "../model.ts";
import type { ClaimIdentity, Delivery } from "../outbox.ts";
import { harnessName } from "../../home/model/format.ts";
import { type GraphIndex, graphIndex } from "./graphIndex.ts";
import { type LoopChip, loopChip } from "./loop.ts";

/** Whose Output it is: the Lead's (or its Navigator's), or a worker's on one Task. */
export interface Viewer {
  readonly role: "lead" | "navigator" | "worker";
  readonly sessionId: string;
  /** The worker's own Task, selected when the tab opens. */
  readonly taskId: string | null;
}

export interface Segment {
  readonly id: string;
  readonly tone: Tone;
  readonly harness: HarnessKind | null;
}

export interface BarPart {
  readonly tone: Tone;
  /** A fraction of the whole, 0–1. */
  readonly share: number;
}

/** One segment per Task, or past 40 Tasks one proportional bar, as the Desktop App's strip. */
export type Strip =
  | { readonly kind: "segments"; readonly segments: ReadonlyArray<Segment> }
  | { readonly kind: "bar"; readonly parts: ReadonlyArray<BarPart> };

export const STRIP_SEGMENTS_MAX = 40;

/** The header's chip: the most urgent thing that needs you, as the Desktop App words it. */
export interface Attention {
  readonly taskId: string;
  readonly text: string;
}

export interface LoopRow {
  readonly kind: "loop";
  readonly id: string;
  readonly title: string;
  /** "round 2 of 3". */
  readonly round: string;
  /** Its exit condition: "until every check on the round's claims passes". */
  readonly chip: LoopChip;
}

/** A Task's facts when its row is open (MR-3c). */
export interface TaskDetail {
  readonly label: string;
  readonly value: string;
}

export interface ClaimView {
  readonly summary: string;
  readonly handed: boolean;
  /** The claim's own question to the user, as written: copy, never itself answerable. */
  readonly question: { readonly id: string; readonly text: string } | null;
}

export type OutputRow = GroupRow | LoopRow | (TaskRow & { readonly stateWord: string });

export interface OutputView {
  readonly name: string;
  /** "led by this session · running", or "led by {lead} · running" for anyone else. */
  readonly ledBy: string;
  readonly state: string;
  /** "5/12 accepted". */
  readonly accepted: string;
  /** How long the constellation has run: "1h 12m". */
  readonly runtime: string;
  readonly strip: Strip;
  readonly attention: Attention | null;
  readonly rows: ReadonlyArray<OutputRow>;
  /** The row open when the tab first shows: the worker's Task, else what needs you. */
  readonly initial: string | null;
}

const BAR_ORDER: ReadonlyArray<Tone> = [
  "needs-you",
  "review",
  "working",
  "blocked",
  "done",
  "failed",
  "waiting",
];

/** Ended Tasks leave the strip; past 40 it is a proportional bar in a fixed order. */
export const stripOf = (rows: ReadonlyArray<TaskRow>): Strip => {
  const counted = rows.filter((r) => r.tone !== "ended");

  if (counted.length <= STRIP_SEGMENTS_MAX)
    return {
      kind: "segments",
      segments: counted.map((r) => ({ id: r.id, tone: r.tone, harness: r.harness })),
    };
  const tally = new Map<Tone, number>();

  for (const r of counted) tally.set(r.tone, (tally.get(r.tone) ?? 0) + 1);

  return {
    kind: "bar",
    parts: BAR_ORDER.flatMap((tone) => {
      const n = tally.get(tone) ?? 0;

      return n === 0 ? [] : [{ tone, share: n / counted.length }];
    }),
  };
};

/** "{id} asks you" before "{id}'s claim handed to you", as Needs you ranks them. */
export const attentionOf = (rows: ReadonlyArray<TaskRow>): Attention | null => {
  const asks = rows.find((r) => r.handed === null && r.tone === "needs-you");

  if (asks !== undefined) return { taskId: asks.id, text: `${asks.id} asks you` };
  const handed = rows.find((r) => r.handed !== null);

  return handed === undefined
    ? null
    : { taskId: handed.id, text: `${handed.id}'s claim handed to you` };
};

/** The Desktop App's state word: "working · 12m", a gate's "after B4, C4" or "ready". */
const stateWord = (index: GraphIndex, row: TaskRow, now: number) => {
  if (row.gate && row.tone === "waiting") {
    // What still blocks it, not every dep: a gate whose deps are all accepted is ready.
    const blockedBy = index.projection.get(row.id)?.blockedBy ?? [];

    return blockedBy.length > 0 ? `after ${idRanges(blockedBy)}` : "ready";
  }

  const attempt = row.tone === "working" ? (index.latest.get(row.id) ?? null) : null;

  if (attempt !== null) return `working · ${elapsed(Date.parse(attempt.startedAt), now)}`;

  return row.word;
};

/** A gate's "after" and a working row's "started 4m ago" move into the state word, as on desktop. */
const secondOf = (row: TaskRow): TaskRow["second"] => {
  if (row.gate && row.second?.kind === "after") return null;

  return row.second?.kind === "note" && row.second.text.startsWith("started ") ? null : row.second;
};

const loopRows = (
  c: Constellation,
  index: GraphIndex
): ReadonlyArray<LoopRow & { readonly order: number }> =>
  (c.loops ?? []).flatMap((loop) => {
    const order = index.order.get(loop.taskId) ?? -1;
    const task = index.task.get(loop.taskId);

    return task === undefined
      ? []
      : [
          {
            kind: "loop" as const,
            id: task.id,
            title: task.title,
            round: `round ${loop.round} of ${loop.cap}`,
            chip: loopChip(loop),
            order,
          },
        ];
  });

/** The declaration order a rail row stands for: a task's own, a group's first member's. */
const orderOf = (index: GraphIndex, row: RailRow): number =>
  (row.kind === "task" ? index.order.get(row.id) : index.groupOrder.get(row.name)) ??
  Number.MAX_SAFE_INTEGER;

/** Loops (parents the rail leaves out) go back where they were declared, among top-level rows. */
const withLoops = (
  c: Constellation,
  index: GraphIndex,
  rows: ReadonlyArray<OutputRow>,
  rail: ReadonlyArray<RailRow>
): ReadonlyArray<OutputRow> => {
  const loops = loopRows(c, index);
  const placed = new Set<string>();
  const out: Array<OutputRow> = [];

  const flush = (before: number) => {
    for (const { order, ...loop } of loops)
      if (order < before && !placed.has(loop.id)) {
        placed.add(loop.id);
        out.push(loop);
      }
  };

  rows.forEach((row, n) => {
    const railRow = rail[n];

    if (railRow !== undefined && (railRow.kind === "group" || railRow.depth === 0))
      flush(orderOf(index, railRow));
    out.push(row);
  });
  flush(Number.MAX_SAFE_INTEGER);

  return out;
};

const ledByOf = (viewer: Viewer, leadTitle: string | null) =>
  viewer.role === "lead" ? "led by this session" : `led by ${leadTitle ?? "the lead"}`;

type Rail = Pick<OutputView, "accepted" | "strip" | "attention" | "rows">;

interface CachedRail {
  readonly now: number;
  readonly opened: ReadonlyMap<string, boolean>;
  readonly projection: GraphIndex["projection"];
  readonly rail: Rail;
}

const rails = new WeakMap<Constellation, CachedRail>();

// State and Attempt determine tones, group counts, gate dependencies and attention.
const sameLayout = (
  before: CachedRail,
  index: GraphIndex,
  now: number,
  opened: ReadonlyMap<string, boolean>
) => {
  if (
    before.now !== now ||
    opened.size !== before.opened.size ||
    index.projection.size !== before.projection.size
  )
    return false;

  for (const [name, open] of opened) if (before.opened.get(name) !== open) return false;

  for (const [id, p] of index.projection) {
    const old = before.projection.get(id);

    if (old?.state !== p.state || old.latestAttemptId !== p.latestAttemptId) return false;
  }

  return true;
};

const updateRail = (c: Constellation, index: GraphIndex, before: CachedRail): Rail => ({
  ...before.rail,
  rows: before.rail.rows.map((row) => {
    if (row.kind !== "task" || before.projection.get(row.id) === index.projection.get(row.id))
      return row;
    const task = index.task.get(row.id);

    if (task === undefined) return row;
    const next = taskRow(c, task, index.projection, before.now);

    return next === null
      ? row
      : { ...row, second: secondOf(next), stateWord: stateWord(index, next, before.now) };
  }),
});

const buildRail = (
  source: ConstellationSource,
  index: GraphIndex,
  now: number,
  opened: ReadonlyMap<string, boolean>
): Rail => {
  const view = constellationView(source, now, opened);

  const rows = view.rows.map((r): OutputRow =>
    r.kind === "group" ? r : { ...r, second: secondOf(r), stateWord: stateWord(index, r, now) }
  );

  return {
    accepted: `${view.bar.done}/${view.bar.total} accepted`,
    strip: stripOf(view.tasks),
    attention: attentionOf(view.tasks),
    rows: withLoops(source.constellation, index, rows, view.rows),
  };
};

export const outputView = (
  source: ConstellationSource,
  viewer: Viewer,
  leadTitle: string | null,
  now: number,
  opened: ReadonlyMap<string, boolean> = new Map()
): OutputView => {
  const c = source.constellation;
  const index = graphIndex(source);
  const before = rails.get(c);

  const rail =
    before !== undefined && sameLayout(before, index, now, opened)
      ? updateRail(c, index, before)
      : buildRail(source, index, now, opened);

  rails.set(c, { now, opened: new Map(opened), projection: index.projection, rail });
  const own = viewer.role === "worker" ? viewer.taskId : null;

  return {
    name: c.name,
    ledBy: ledByOf(viewer, leadTitle),
    state: c.state,
    ...rail,
    runtime: elapsed(Date.parse(c.createdAt), now),
    initial: own ?? rail.attention?.taskId ?? null,
  };
};

const sentBackWord = (n: number): string | null =>
  Match.value(n).pipe(
    Match.when(0, () => null),
    Match.when(1, () => "sent back once"),
    Match.when(2, () => "sent back twice"),
    Match.orElse(() => `sent back ${n} times`)
  );

/** MR-3c: Attempt, Worker, Branch and Unblocks for an open row. */
export const taskDetail = (
  source: ConstellationSource,
  taskId: string,
  viewer: Viewer
): ReadonlyArray<TaskDetail> => {
  const index = graphIndex(source);
  const task = index.task.get(taskId);
  const attempts = index.attempts.get(taskId) ?? [];
  const attempt = index.latest.get(taskId) ?? null;
  const unblocks = index.unblocks.get(taskId) ?? [];

  if (task === undefined) return [];
  const sentBack = attempts.filter((a) => AttemptCause.guards.SentBack(a.cause)).length;
  const harness = attempt?.workerHarness ?? task.suggested?.harness ?? null;
  const worker = attempt !== null && attempt.sessionId === viewer.sessionId ? "this session" : null;

  const details: ReadonlyArray<TaskDetail | null> = [
    attempt === null
      ? null
      : {
          label: "Attempt",
          value: [String(attempts.length), sentBackWord(sentBack)].filter(Boolean).join(" · "),
        },
    attempt === null && harness === null
      ? null
      : {
          label: "Worker",
          value: [worker, harness === null ? null : harnessName(harness)]
            .filter(Boolean)
            .join(" · "),
        },
    attempt === null ? null : { label: "Branch", value: attempt.branch },
    unblocks.length === 0 ? null : { label: "Unblocks", value: idRanges(unblocks) },
  ];

  return details.flatMap((d) => (d === null || d.value === "" ? [] : [d]));
};

/** The open row's claim: the handed one the user decides, else the latest claim in review. */
export const claimOf = (source: ConstellationSource, row: TaskRow): ClaimView | null => {
  const index = graphIndex(source);
  const id = row.handed?.attemptId ?? null;

  const attempt = id === null ? (index.latest.get(row.id) ?? null) : (index.byId.get(id) ?? null);

  if (attempt?.claim == null || (row.handed === null && row.tone !== "review")) return null;
  const asked = attempt.claim.questions.find((q) => q.to === "user") ?? null;

  return {
    summary: attempt.claim.summary,
    handed: row.handed !== null,
    question: asked === null ? null : { id: asked.id, text: asked.text },
  };
};

/** The Task's latest claim, which a delivery must match to sit on its row. */
export const claimIdentityOf = (
  source: ConstellationSource,
  taskId: string
): ClaimIdentity | null => {
  const attempt = graphIndex(source).latest.get(taskId);

  return attempt?.claim == null
    ? null
    : { attemptId: attempt.id, head: shortSha(attempt.claim.head) };
};

/** What an open row shows of its questions. */
export interface OpenedParts {
  /** The claim's own question, as copy. */
  readonly claimQuestion: string | null;
  /** The live question, answerable. */
  readonly ask: Ask | null;
}

/**
 * An open row's parts. The live question gets its Answer whether or not the claim is handed, once;
 * the claim's own question is copy, left out when it is that live question.
 */
export const openedParts = (claim: ClaimView | null, ask: Ask | null): OpenedParts => {
  const q = claim?.question ?? null;

  return { claimQuestion: q === null || q.id === ask?.questionId ? null : q.text, ask };
};

/** A narrow row's one mark: ✗ if any failed, ✓ only when every check passed, else ○. */
export const checksMark = (checks: ReadonlyArray<Check>): Check["result"] => {
  if (checks.some((c) => c.result === "failed")) return "failed";

  return checks.length > 0 && checks.every((c) => c.result === "passed") ? "passed" : "reported";
};

/** The folds with `taskId` unfolded, so a jump to it lands on a row that is there. */
export const reveal = (
  source: ConstellationSource,
  opened: ReadonlyMap<string, boolean>,
  taskId: string
): ReadonlyMap<string, boolean> => {
  const group = graphIndex(source).task.get(taskId)?.group ?? null;

  return group === null || opened.get(group) === true ? opened : new Map(opened).set(group, true);
};

/** Where a Task's row sits in the rows, or -1 when a fold hides it. */
export const rowIndexOf = (rows: ReadonlyArray<OutputRow>, taskId: string): number =>
  rows.findIndex((r) => r.kind === "task" && r.id === taskId);

/** A worker's open question to the user: what answers it, and the Worker's own session. */
export interface Ask {
  readonly text: string;
  readonly attemptId: string;
  readonly questionId: string;
  readonly sessionId: string;
  /** The Host the Worker runs on, which need not be the graph's. */
  readonly hostId: string;
}

export const askOf = (source: ConstellationSource, taskId: string): Ask | null => {
  const index = graphIndex(source);
  const attempt = index.latest.get(taskId);

  if (attempt === undefined) return null;

  const open = index.question.get(attempt.id);

  return open === undefined
    ? null
    : {
        text: open.question.text,
        attemptId: attempt.id,
        questionId: open.question.id,
        sessionId: attempt.sessionId,
        hostId: attempt.hostId,
      };
};

/**
 * Whether a row shows its verdict controls: an open handed claim, or any delivery still on its
 * way, open or not, so a failed answer to the lead never hides when the claim leaves the user.
 */
export const verdictShown = (row: TaskRow, open: boolean, delivery: Delivery | null): boolean =>
  delivery !== null || (open && row.handed !== null);

/** Undelivered verdicts no visible row carries: a replacement claim or a fold would hide them. */
export const strayOf = <T extends { readonly delivery: Delivery }>(
  undelivered: ReadonlyArray<T>,
  rows: ReadonlyArray<OutputRow>,
  deliveryOf: (row: TaskRow) => Delivery | null
): ReadonlyArray<T> => {
  if (undelivered.length === 0) return undelivered;
  const visible = new Map<string, TaskRow>();

  for (const r of rows) if (r.kind === "task") visible.set(r.id, r);

  // Only the rows a delivery names are asked, so the cost is the rows plus the deliveries.
  return undelivered.filter((s) => {
    const row = visible.get(s.delivery.input.taskId);

    return row === undefined || deliveryOf(row)?.key !== s.delivery.key;
  });
};

export const rowKey = (row: OutputRow): string =>
  `${row.kind}:${row.kind === "group" ? row.name : row.id}`;

/** The next rows, each unchanged one the previous object, so a memoised row skips its render. */
export const reuseRows = (
  previous: ReadonlyArray<OutputRow>,
  next: ReadonlyArray<OutputRow>
): ReadonlyArray<OutputRow> => {
  const before = new Map(previous.map((r) => [rowKey(r), r]));

  return next.map((r) => {
    const old = before.get(rowKey(r));

    if (old === r) return r;

    // Rows are plain data, so equal JSON is an equal row.
    return old !== undefined && JSON.stringify(old) === JSON.stringify(r) ? old : r;
  });
};
