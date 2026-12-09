/**
 * The Lead preview's GROUPS: one line per group with its bar and tally, a Loop as its own line,
 * ranked by what needs attention; the rest fold into one line.
 */
import {
  type LoopReading,
  SEVERITY_RANK,
  type Severity,
  type TaskId,
  type TaskState,
} from "@polaris/protocol";
import { Predicate } from "effect";
import type {
  ConstellationData,
  LoopData,
  TaskData,
  TaskRow,
} from "../../constellation/model/index.ts";
import { ancestors, rootGroup } from "../../constellation/model/tree.ts";
import { GROUPS_CAP, type GroupsLine, type GroupsOverflow, type LoopLine } from "../model/types.ts";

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
  const loopTask = ancestors(byId, row.task.id).find((t) => loops.has(t.id));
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

  return [...bins.values()];
};

const allDone = (rows: ReadonlyArray<TaskRow>) => rows.every((r) => r.projection.state === "done");

const count = (rows: ReadonlyArray<TaskRow>, bucket: TaskRow["look"]["bucket"]) =>
  rows.filter((r) => r.look.bucket === bucket).length;

/** Most attention first: needs you, then blocked, in review, working; finished groups last. */
const attention = (bin: Bin): ReadonlyArray<number> => [
  count(bin.rows, "needs-you"),
  count(bin.rows, "blocked"),
  count(bin.rows, "review"),
  count(bin.rows, "working"),
  allDone(bin.rows) ? 0 : 1,
];

const byAttention = (a: Bin, b: Bin) => {
  const left = attention(a);
  const right = attention(b);
  const at = left.findIndex((n, i) => n !== right[i]);

  return at === -1 ? 0 : (right[at] ?? 0) - (left[at] ?? 0);
};

const segmentsOf = (rows: ReadonlyArray<TaskRow>) => {
  const out: Partial<Record<TaskState, number>> = {};

  for (const row of rows) out[row.projection.state] = (out[row.projection.state] ?? 0) + 1;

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
    overflow: { groups: rest.length, done: rest.filter((b) => allDone(b.rows)).length },
  };
};
