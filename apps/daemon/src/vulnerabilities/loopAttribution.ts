import type { Constellation, TaskId, Vulnerability, WorktreeId } from "@polaris/protocol";
import { Effect, Option } from "effect";
import type { ReadModel } from "../store/model.ts";
import { listed, type VulnerabilityBook } from "../store/vulnerabilities.ts";
import { loopBaseline } from "./baseline.ts";
import { unchangedCode } from "./preExisting.ts";

const checkoutPath = (model: ReadModel, graph: Constellation, id: WorktreeId | undefined) => {
  if (id === undefined) return model.workspaces.get(graph.workspaceId)?.path;
  const worktree = model.worktrees.get(id);

  return worktree?.workspaceId === graph.workspaceId ? worktree.path : undefined;
};

const checkoutsOf = (
  book: VulnerabilityBook,
  record: Vulnerability,
  lead: WorktreeId | undefined
) => {
  const ids = new Set([lead]);

  if (record.credits.length === 0) return undefined;

  for (const credit of record.credits) {
    const sweep = book.sweeps.get(credit.sweepId);

    if (sweep === undefined) return undefined;
    ids.add(sweep.worktreeId);
  }

  return [...ids];
};

/** A stored label alone is not evidence for this Loop's current reviewed checkout. */
export const loopAttribution = Effect.fnUntraced(function* (
  model: ReadModel,
  book: VulnerabilityBook,
  graph: Constellation,
  loop: TaskId,
  lead: WorktreeId | undefined
) {
  const records = listed(book);
  const base = loopBaseline(graph, loop);

  const candidates = new Map(
    records.flatMap((v) => {
      if (base === undefined || v.status !== "open" || v.preExisting !== true) return [];
      const ids = checkoutsOf(book, v, lead);

      return ids === undefined ? [] : [[v, ids]];
    })
  );

  const locations = [...candidates.keys()].flatMap((v) => v.locations);

  const checks = yield* Effect.forEach(
    new Set([...candidates.values()].flat()),
    (id) => {
      const cwd = checkoutPath(model, graph, id);

      const check =
        cwd === undefined ? Effect.succeed(undefined) : unchangedCode(cwd, base, locations);

      return Effect.map(check, (classify) => [id, classify] as const);
    },
    { concurrency: 2 }
  ).pipe(Effect.timeoutOption("4 seconds"), Effect.map(Option.getOrElse(() => [])));

  const verified = new Map(checks);

  return records.map((v) => ({
    id: v.id,
    status: v.status,
    severity: v.severity,
    preExisting:
      candidates.get(v)?.every((id) => verified.get(id)?.(v.locations) === true) === true,
  }));
});
