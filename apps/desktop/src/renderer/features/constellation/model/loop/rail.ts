/**
 * A Loop on the rail (DESIGN.md, Constellation → Loops): which children a Round shows, an
 * earlier Round's rows from that Round's Attempts, and the well and return line rows draw.
 */
import type { AttemptState, TaskState } from "@polaris/protocol";
import { type TaskContext, type TaskRow, taskRow } from "../task.ts";
import type { AttemptData } from "../types.ts";

/** A child shows in Round `round` when it is fixed, or a fix Task mapped in that Round. */
export const inRound = (task: { readonly round?: number | null }, round: number) =>
  task.round == null || task.round === round;

const STATE: Readonly<Record<AttemptState, TaskState>> = {
  working: "working",
  blocked: "blocked",
  review: "review",
  accepted: "done",
  rejected: "failed",
  lost: "lost",
  failed: "failed",
};

/** A child with no Attempt in the Round: ready when the Daemon says so, else waiting. */
const unrun = (state: TaskState): TaskState => (state === "ready" ? "ready" : "waiting");

/**
 * The row as it stands in Round `round`: its Attempts in that Round, the last one's state. A
 * row whose latest Attempt is that Round's is already it; one with none there reads waiting.
 */
export const roundRow = (row: TaskRow, round: number, ctx: TaskContext): TaskRow => {
  if (row.attempt?.round === round) return row;

  const id = row.task.id;

  const history: ReadonlyArray<AttemptData> = (ctx.attempts.get(id) ?? []).filter(
    (a) => a.round === round
  );

  const last = history.at(-1);

  const projection = {
    ...row.projection,
    state: last === undefined ? unrun(row.projection.state) : STATE[last.state],
    latestAttemptId: last?.id ?? null,
    blockedBy: [],
    liveness: null,
  };

  const shifted: TaskContext = {
    ...ctx,
    attempts: new Map(ctx.attempts).set(id, [...history]),
    projections: new Map(ctx.projections).set(id, projection),
    blocks: new Map(),
  };

  return { ...taskRow(row.task, row.nested, shifted, row.tree), also: row.also };
};

/** Where a row sits in its Loop's return line: drawn from the last child back to the first. */
export type ReturnPart = "none" | "start" | "through" | "end";

/** A row inside a Loop's well: the bracket's top and bottom, and the return line's segment. */
export interface WellPart {
  readonly loop: string;
  /** The Loop row's depth, where the bracket starts. */
  readonly depth: number;
  readonly top: boolean;
  readonly bottom: boolean;
  readonly line: ReturnPart;
}

interface Placed {
  readonly key: string;
  readonly depth: number;
  /** An open Loop row's Task id; null for any other row. */
  readonly loop: string | null;
}

const partsOf = (rows: ReadonlyArray<Placed>, loop: Placed): ReadonlyArray<[string, WellPart]> => {
  const children = rows.filter((r) => r.depth === loop.depth + 1);
  const first = children.at(0)?.key;
  const last = children.at(-1)?.key;
  const firstAt = rows.findIndex((r) => r.key === first);
  const lastAt = rows.findIndex((r) => r.key === last);
  const drawn = children.length >= 2;

  const lineAt = (n: number): ReturnPart => {
    if (!drawn || n < firstAt || n > lastAt) return "none";

    if (n === firstAt) return "start";

    return n === lastAt ? "end" : "through";
  };

  const all = [loop, ...rows];

  return all.map((r, n) => [
    r.key,
    {
      loop: loop.loop ?? "",
      depth: loop.depth,
      top: n === 0,
      bottom: n === all.length - 1,
      line: n === 0 ? "none" : lineAt(n - 1),
    },
  ]);
};

/** Each row inside an open Loop, with its part of the well; a folded Loop is its row alone. */
export const wellsOf = (rows: ReadonlyArray<Placed>): ReadonlyMap<string, WellPart> => {
  const out = new Map<string, WellPart>();

  for (let n = 0; n < rows.length; n++) {
    const loop = rows[n];

    if (loop?.loop == null) continue;
    let end = n + 1;

    while (end < rows.length && (rows[end]?.depth ?? 0) > loop.depth) end++;

    for (const [key, part] of partsOf(rows.slice(n + 1, end), loop)) out.set(key, part);
  }

  return out;
};
