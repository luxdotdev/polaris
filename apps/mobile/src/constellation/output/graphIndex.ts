/**
 * The graph facts the Output's rows read, indexed once per source: each Task's declaration order,
 * group, projection, Attempts and dependents. A large rail reads them by id, never by scanning.
 */
import type { Attempt, Task, TaskProjection } from "@polaris/protocol";
import type { ConstellationSource } from "../model.ts";

export interface GraphIndex {
  readonly task: ReadonlyMap<string, Task>;
  /** Declaration order of each Task. */
  readonly order: ReadonlyMap<string, number>;
  /** Declaration order of each group's first member. */
  readonly groupOrder: ReadonlyMap<string, number>;
  readonly projection: ReadonlyMap<string, TaskProjection>;
  readonly attempts: ReadonlyMap<string, ReadonlyArray<Attempt>>;
  /** The latest-started Attempt of each Task. */
  readonly latest: ReadonlyMap<string, Attempt>;
  /** The Tasks that depend on each Task, in declaration order. */
  readonly unblocks: ReadonlyMap<string, ReadonlyArray<string>>;
}

const cache = new WeakMap<ConstellationSource, GraphIndex>();

let builds = 0;

/** How many indexes have been built: a source is indexed once, however often it is read. */
export const indexBuilds = (): number => builds;

const push = <V>(map: Map<string, Array<V>>, key: string, value: V) => {
  const list = map.get(key);

  if (list === undefined) map.set(key, [value]);
  else list.push(value);
};

const build = (source: ConstellationSource): GraphIndex => {
  const c = source.constellation;
  const task = new Map<string, Task>();
  const order = new Map<string, number>();
  const groupOrder = new Map<string, number>();
  const attempts = new Map<string, Array<Attempt>>();
  const latest = new Map<string, Attempt>();
  const unblocks = new Map<string, Array<string>>();

  c.tasks.forEach((t, n) => {
    task.set(t.id, t);
    order.set(t.id, n);

    if (t.group != null && !groupOrder.has(t.group)) groupOrder.set(t.group, n);

    for (const dep of t.deps) push(unblocks, dep, t.id);
  });

  for (const a of c.attempts) {
    push(attempts, a.taskId, a);
    const before = latest.get(a.taskId);

    if (before === undefined || a.startedAt >= before.startedAt) latest.set(a.taskId, a);
  }

  builds += 1;

  return {
    task,
    order,
    groupOrder,
    projection: new Map(source.projections.map((p) => [p.taskId, p])),
    attempts,
    latest,
    unblocks,
  };
};

export const graphIndex = (source: ConstellationSource): GraphIndex => {
  const known = cache.get(source);

  if (known !== undefined) return known;
  const index = build(source);

  cache.set(source, index);

  return index;
};
