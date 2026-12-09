/**
 * The Lead preview's GROUPS: one line per group with its bar and tally, a Loop as its own line,
 * ranked by what needs attention; the rest fold into one line.
 */
import { type LoopReading, SEVERITY_RANK, type Severity, type TaskId } from "@polaris/protocol";
import { Predicate } from "effect";
import type {
  ConstellationData,
  LoopData,
  TaskData,
  TaskRow,
} from "../../constellation/model/index.ts";
import { loopState } from "../../constellation/model/loop/project.ts";
import { ancestors, rootGroup } from "../../constellation/model/tree.ts";
import {
  GROUPS_CAP,
  type GroupSegment,
  type GroupsLine,
  type GroupsOverflow,
  type LoopLine,
} from "../model/types.ts";

/** Where the tab's large layout puts roots without a group. */
const GATES = "Gates";

const OTHER = "Other tasks";

interface Bin {
  readonly key: string;
  readonly id: TaskId;
  readonly name: string;
  readonly loop: LoopData | null;
  readonly rows: Array<TaskRow>;
}

const groupName = (byId: ReadonlyMap<string, TaskData>, task: TaskData) => {
  const group = rootGroup(byId, task);

  if (group !== null) return group;
  const root = ancestors(byId, task.id).at(-1) ?? task;

  return root.kind === "gate" ? GATES : OTHER;
};

/** The bin a leaf counts in: its nearest Loop, else its root's group. */
const binOf = (
  row: TaskRow,
  byId: ReadonlyMap<string, TaskData>,
  loops: ReadonlyMap<string, LoopData>
): Omit<Bin, "rows"> => {
  const loopTask = [row.task, ...ancestors(byId, row.task.id)].find((t) => loops.has(t.id));
  const loop = loopTask === undefined ? undefined : loops.get(loopTask.id);

  if (loopTask !== undefined && loop !== undefined)
    return { key: `loop\u0000${loopTask.id}`, id: loopTask.id, name: loopTask.title, loop };
  const name = groupName(byId, row.task);

  return { key: `group\u0000${name}`, id: row.task.id, name, loop: null };
};

const binsOf = (c: ConstellationData, rows: ReadonlyArray<TaskRow>): ReadonlyArray<Bin> => {
  const byId = new Map(c.tasks.map((t) => [t.id, t]));
  const loops = new Map((c.loops ?? []).map((l) => [l.taskId, l]));
  const bins = new Map<string, Bin>();

  for (const row of rows) {
    const at = binOf(row, byId, loops);
    const bin = bins.get(at.key) ?? { ...at, rows: [] };

    bin.rows.push(row);
    bins.set(at.key, bin);
  }

  // A Loop with no Tasks in its Round still has its line.
  for (const loop of loops.values()) {
    const task = byId.get(loop.taskId);
    const key = `loop\u0000${loop.taskId}`;

    if (task !== undefined && !task.canceled && !bins.has(key))
      bins.set(key, { key, id: task.id, name: task.title, loop, rows: [] });
  }

  return [...bins.values()];
};

const allDone = (rows: ReadonlyArray<TaskRow>) => rows.every((r) => r.projection.state === "done");

type Bucket = TaskRow["look"]["bucket"];

/** A Loop's own state over its Round's: "waiting" leaves the Round's Tasks to speak. */
const ownState = (loop: LoopData, rows: ReadonlyArray<TaskRow>) =>
  loopState(loop.status, allDone(rows) ? "done" : "waiting");

/** What a Loop adds beyond its Tasks: handed up to you, stopped, or awaiting its exit check. */
const ownBucket = (bin: Bin): Bucket | null => {
  if (bin.loop === null) return null;
  const own = ownState(bin.loop, bin.rows);

  if (own === "blocked" && bin.loop.handedUpAt !== null) return "needs-you";

  return own === "blocked" || own === "working" ? own : null;
};

const isDone = (bin: Bin) =>
  bin.loop === null ? allDone(bin.rows) : ownState(bin.loop, bin.rows) === "done";

const count = (bin: Bin, own: Bucket | null, bucket: Bucket) =>
  bin.rows.filter((r) => r.look.bucket === bucket).length + (own === bucket ? 1 : 0);

/** Most attention first: needs you, then blocked, in review, working; finished groups last. */
const attention = (bin: Bin): ReadonlyArray<number> => {
  const own = ownBucket(bin);

  return [
    count(bin, own, "needs-you"),
    count(bin, own, "blocked"),
    count(bin, own, "review"),
    count(bin, own, "working"),
    isDone(bin) ? 0 : 1,
  ];
};

const byAttention = (a: Bin, b: Bin) => {
  const left = attention(a);
  const right = attention(b);
  const at = left.findIndex((n, i) => n !== right[i]);

  return at === -1 ? 0 : (right[at] ?? 0) - (left[at] ?? 0);
};

/** By the row's bucket, as the Lead preview's strip counts; an ended Task keeps its own state. */
const segmentOf = (row: TaskRow): GroupSegment =>
  row.look.bucket === "ended" ? row.projection.state : row.look.bucket;

/** One count per segment; each Task counts once, so the counts sum to the line's total. */
export const segmentsOf = (rows: ReadonlyArray<TaskRow>) => {
  const out: Partial<Record<GroupSegment, number>> = {};

  for (const row of rows) out[segmentOf(row)] = (out[segmentOf(row)] ?? 0) + 1;

  return out;
};

export interface OpenSeverity {
  readonly severity: Severity | null;
  readonly count: number;
}

/** The highest Severity a Count reading left open, and how many at it. */
export const openOf = (reading: LoopReading | null | undefined): OpenSeverity => {
  if (reading == null || !Predicate.isTagged(reading, "Count")) return { severity: null, count: 0 };

  const top = (reading.breakdown ?? [])
    .filter((b) => b.count > 0)
    .toSorted((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])[0];

  return top === undefined ? { severity: null, count: 0 } : top;
};

const loopLineOf = (bin: Bin, loop: LoopData): LoopLine => {
  const open = openOf(loop.rounds.findLast((r) => r.reading !== null)?.reading);

  return {
    kind: "loop",
    id: bin.id,
    name: bin.name,
    round: loop.round,
    cap: loop.cap,
    openSeverity: open.severity,
    openCount: open.count,
  };
};

const lineOf = (bin: Bin): GroupsLine =>
  bin.loop === null
    ? {
        kind: "group",
        id: bin.id,
        name: bin.name,
        segments: segmentsOf(bin.rows),
        done: bin.rows.filter((r) => r.projection.state === "done").length,
        total: bin.rows.length,
      }
    : loopLineOf(bin, bin.loop);

const ranked = (c: ConstellationData, rows: ReadonlyArray<TaskRow>) =>
  binsOf(c, rows).toSorted(byAttention);

/** Every group and Loop line, most attention first; ties keep the graph's order. */
export const rankedGroups = (
  c: ConstellationData,
  rows: ReadonlyArray<TaskRow>
): ReadonlyArray<GroupsLine> => ranked(c, rows).map(lineOf);

export interface CappedGroups {
  readonly groups: ReadonlyArray<GroupsLine>;
  readonly overflow: GroupsOverflow;
}

/** The capped lines and "+ N groups, M done" for the rest. */
export const cappedGroups = (c: ConstellationData, rows: ReadonlyArray<TaskRow>): CappedGroups => {
  const bins = ranked(c, rows);
  const rest = bins.slice(GROUPS_CAP);

  return {
    groups: bins.slice(0, GROUPS_CAP).map(lineOf),
    overflow: { groups: rest.length, done: rest.filter(isDone).length },
  };
};
