/**
 * The graph facts the Output's rows read, indexed once per graph: each Task's declaration order,
 * group, projection, Attempts and dependents. A large rail reads them by id, never by scanning.
 */
import {
  type Attempt,
  type Constellation,
  type OpenQuestion,
  type Task,
  type TaskProjection,
  liveQuestions,
  waitsOnUser,
} from "@polaris/protocol";
import type { ConstellationSource } from "../model.ts";

interface GraphFacts {
  readonly byId: ReadonlyMap<string, Attempt>;
  readonly question: ReadonlyMap<string, OpenQuestion>;
  readonly task: ReadonlyMap<string, Task>;
  /** Declaration order of each Task. */
  readonly order: ReadonlyMap<string, number>;
  /** Declaration order of each group's first member. */
  readonly groupOrder: ReadonlyMap<string, number>;
  readonly attempts: ReadonlyMap<string, ReadonlyArray<Attempt>>;
  /** The latest-started Attempt of each Task. */
  readonly latest: ReadonlyMap<string, Attempt>;
  /** The Tasks that depend on each Task, in declaration order. */
  readonly unblocks: ReadonlyMap<string, ReadonlyArray<string>>;
}

export interface GraphIndex extends GraphFacts {
  readonly projection: ReadonlyMap<string, TaskProjection>;
}

const graphs = new WeakMap<Constellation, GraphFacts>();

const cache = new WeakMap<ConstellationSource, GraphIndex>();

let builds = 0;

/** How many indexes have been built: a graph is indexed once, however often it is read. */
export const indexBuilds = (): number => builds;

const push = <V>(map: Map<string, Array<V>>, key: string, value: V) => {
  const list = map.get(key);

  if (list === undefined) map.set(key, [value]);
  else list.push(value);
};

export const graphFacts = (c: Constellation): GraphFacts => {
  const known = graphs.get(c);

  if (known !== undefined) return known;
  const byId = new Map<string, Attempt>();
  const question = new Map<string, OpenQuestion>();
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
    byId.set(a.id, a);
    push(attempts, a.taskId, a);
    const before = latest.get(a.taskId);

    if (before === undefined || a.startedAt >= before.startedAt) latest.set(a.taskId, a);
  }

  for (const q of c.openQuestions) {
    const attempt = byId.get(q.attemptId);

    if (
      attempt !== undefined &&
      waitsOnUser(q) &&
      !question.has(q.attemptId) &&
      liveQuestions([q], [attempt]).length > 0
    )
      question.set(q.attemptId, q);
  }

  builds += 1;

  const facts = {
    byId,
    question,
    task,
    order,
    groupOrder,
    attempts,
    latest,
    unblocks,
  };

  graphs.set(c, facts);

  return facts;
};

export const graphIndex = (source: ConstellationSource): GraphIndex => {
  const known = cache.get(source);

  if (known !== undefined) return known;

  const index = {
    ...graphFacts(source.constellation),
    projection: new Map(source.projections.map((p) => [p.taskId, p])),
  };

  cache.set(source, index);

  return index;
};
