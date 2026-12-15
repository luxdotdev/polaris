/**
 * The Output's Constellation tab (DESIGN.md, Mobile redesign mockups MR-3a–3c), a port of the
 * Desktop App's tab: the header ("led by this session · running"), the progress strip, the next
 * thing that needs you, and the rail rows with loops and gates. Pure; `ConstellationTab` draws it.
 */
import {
  type Attempt,
  AttemptCause,
  type Constellation,
  type HarnessKind,
} from "@polaris/protocol";
import { Match } from "effect";
import { elapsed, idRanges } from "../copy.ts";
import {
  type ConstellationSource,
  constellationView,
  type GroupRow,
  type RailRow,
  type TaskRow,
  type Tone,
} from "../model.ts";
import { harnessName } from "../../home/model/format.ts";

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
}

/** A Task's facts when its row is open (MR-3c). */
export interface TaskDetail {
  readonly label: string;
  readonly value: string;
}

export interface ClaimView {
  readonly summary: string;
  readonly handed: boolean;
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
  readonly segments: ReadonlyArray<Segment>;
  readonly attention: Attention | null;
  readonly rows: ReadonlyArray<OutputRow>;
  /** The row open when the tab first shows: the worker's Task, else what needs you. */
  readonly initial: string | null;
}

const taskRows = (rows: ReadonlyArray<RailRow>) =>
  rows.flatMap((r) => (r.kind === "task" ? [r] : []));

/** "{id} asks you" before "{id}'s claim handed to you", as Needs you ranks them. */
export const attentionOf = (rows: ReadonlyArray<TaskRow>): Attention | null => {
  const asks = rows.find((r) => r.handed === null && r.tone === "needs-you");

  if (asks !== undefined) return { taskId: asks.id, text: `${asks.id} asks you` };
  const handed = rows.find((r) => r.handed !== null);

  return handed === undefined
    ? null
    : { taskId: handed.id, text: `${handed.id}'s claim handed to you` };
};

const latestOf = (c: Constellation, taskId: string): Attempt | null =>
  c.attempts
    .filter((a) => a.taskId === taskId)
    .reduce<Attempt | null>(
      (latest, a) => (latest === null || a.startedAt >= latest.startedAt ? a : latest),
      null
    );

/** The Desktop App's state word: "working · 12m", a gate's "after B4, C4" or "ready". */
const stateWord = (c: Constellation, row: TaskRow, now: number) => {
  if (row.gate && row.tone === "waiting")
    return row.second?.kind === "after" ? `after ${row.second.ids}` : "ready";

  const attempt = row.tone === "working" ? latestOf(c, row.id) : null;

  if (attempt !== null) return `working · ${elapsed(Date.parse(attempt.startedAt), now)}`;

  return row.word;
};

/** A gate's "after" and a working row's "started 4m ago" move into the state word, as on desktop. */
const secondOf = (row: TaskRow): TaskRow["second"] => {
  if (row.gate && row.second?.kind === "after") return null;

  return row.second?.kind === "note" && row.second.text.startsWith("started ") ? null : row.second;
};

const loopRows = (c: Constellation): ReadonlyArray<LoopRow & { readonly order: number }> =>
  (c.loops ?? []).flatMap((loop) => {
    const order = c.tasks.findIndex((t) => t.id === loop.taskId);
    const task = c.tasks[order];

    return task === undefined
      ? []
      : [
          {
            kind: "loop" as const,
            id: task.id,
            title: task.title,
            round: `round ${loop.round} of ${loop.cap}`,
            order,
          },
        ];
  });

/** The declaration order a rail row stands for: a task's own, a group's first member's. */
const orderOf = (c: Constellation, row: RailRow): number => {
  const index =
    row.kind === "task"
      ? c.tasks.findIndex((t) => t.id === row.id)
      : c.tasks.findIndex((t) => t.group === row.name);

  return index < 0 ? Number.MAX_SAFE_INTEGER : index;
};

/** Loops (parents the rail leaves out) go back where they were declared, among top-level rows. */
const withLoops = (
  c: Constellation,
  rows: ReadonlyArray<OutputRow>,
  rail: ReadonlyArray<RailRow>
): ReadonlyArray<OutputRow> => {
  const loops = loopRows(c);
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
      flush(orderOf(c, railRow));
    out.push(row);
  });
  flush(Number.MAX_SAFE_INTEGER);

  return out;
};

const ledByOf = (viewer: Viewer, leadTitle: string | null) =>
  viewer.role === "lead" ? "led by this session" : `led by ${leadTitle ?? "the lead"}`;

export const outputView = (
  source: ConstellationSource,
  viewer: Viewer,
  leadTitle: string | null,
  now: number,
  opened: ReadonlyMap<string, boolean> = new Map()
): OutputView => {
  const c = source.constellation;
  const view = constellationView(source, now, opened);
  const everyGroup = new Map(c.tasks.flatMap((t) => (t.group == null ? [] : [[t.group, true]])));
  const all = taskRows(constellationView(source, now, everyGroup).rows);

  const rows = view.rows.map((r): OutputRow =>
    r.kind === "group" ? r : { ...r, second: secondOf(r), stateWord: stateWord(c, r, now) }
  );

  const attention = attentionOf(all);
  const own = viewer.role === "worker" ? viewer.taskId : null;

  return {
    name: c.name,
    ledBy: ledByOf(viewer, leadTitle),
    state: c.state,
    accepted: `${view.bar.done}/${view.bar.total} accepted`,
    runtime: elapsed(Date.parse(c.createdAt), now),
    segments: all
      .filter((r) => r.tone !== "ended")
      .map((r) => ({ id: r.id, tone: r.tone, harness: r.harness })),
    attention,
    rows: withLoops(c, rows, view.rows),
    initial: own ?? attention?.taskId ?? null,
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
  const c = source.constellation;
  const task = c.tasks.find((t) => t.id === taskId);
  const attempts = c.attempts.filter((a) => a.taskId === taskId);
  const attempt = latestOf(c, taskId);
  const unblocks = c.tasks.filter((t) => t.deps.some((d) => d === taskId)).map((t) => t.id);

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
  const c = source.constellation;
  const id = row.handed?.attemptId ?? null;
  const attempt = id === null ? latestOf(c, row.id) : (c.attempts.find((a) => a.id === id) ?? null);

  if (attempt?.claim == null || (row.handed === null && row.tone !== "review")) return null;

  return { summary: attempt.claim.summary, handed: row.handed !== null };
};
