import type { Constellation, TaskId, Vulnerability, WorktreeId } from "@polaris/protocol";
import { Effect } from "effect";
import type { ReadModel } from "../store/model.ts";
import {
  hasVerifiedAttribution,
  listed,
  type VulnerabilityBook,
} from "../store/vulnerabilities.ts";
import { labelAgreement } from "./labelAgreement.ts";
import { loopBaseline, loopCountBasis } from "./baseline.ts";
import { unchangedCode } from "./preExisting.ts";
import { checkoutOf, sameCheckout, sweepInCheckout } from "./scope.ts";

const checkoutPath = (model: ReadModel, graph: Constellation, id: WorktreeId | undefined) => {
  if (id === undefined) return model.workspaces.get(graph.workspaceId)?.path;
  const worktree = model.worktrees.get(id);

  return worktree?.workspaceId === graph.workspaceId ? worktree.path : undefined;
};

const checkoutsOf = (
  model: ReadModel,
  book: VulnerabilityBook,
  record: Vulnerability,
  lead: WorktreeId | undefined
) => {
  const ids = new Set([lead]);

  if (record.credits.length === 0) return undefined;

  for (const credit of record.credits) {
    const sweep = book.sweeps.get(credit.sweepId);

    if (sweep === undefined) return undefined;
    const scope = checkoutOf(model, record.workspaceId, sweep.worktreeId);

    if (!sweepInCheckout(sweep, scope)) return undefined;
    ids.add(sweep.worktreeId);
  }

  return [...ids];
};

/**
 * A stored label alone is not evidence for this Loop's current reviewed checkout, and a verified
 * one leaves the count only once a second party agreed with it (`agreedBy`).
 */
export const loopAttribution = Effect.fnUntraced(function* (
  model: ReadModel,
  book: VulnerabilityBook,
  graph: Constellation,
  loop: TaskId,
  lead: WorktreeId | undefined
) {
  const records = listed(book);
  const baseline = loopBaseline(graph, loop);
  const review = baseline?.review;
  const acceptedChanges = baseline?.acceptedChanges ?? [];
  const pinned = review === undefined ? [] : [review, ...acceptedChanges];

  const candidates = new Map(
    records.flatMap((v) => {
      if (
        !baseline?.complete ||
        review === undefined ||
        v.status !== "open" ||
        !hasVerifiedAttribution(v)
      )
        return [];
      const ids = checkoutsOf(model, book, v, lead);

      return ids === undefined ? [] : [[v, ids]];
    })
  );

  const locations = [...candidates.keys()].flatMap((v) => v.locations);

  const verified = new Map<
    WorktreeId | undefined,
    (locations: Vulnerability["locations"]) => boolean
  >();

  yield* Effect.forEach(
    new Set([...candidates.values()].flat()),
    (id) => {
      const cwd = checkoutPath(model, graph, id);

      if (cwd === undefined || review === undefined) return Effect.void;

      const scope = checkoutOf(model, graph.workspaceId, id);

      return Effect.map(unchangedCode(cwd, review.base, locations, pinned), (classify) => {
        if (classify !== undefined && sameCheckout(scope, checkoutOf(model, graph.workspaceId, id)))
          verified.set(id, classify);
      });
    },
    { concurrency: 2, discard: true }
  ).pipe(Effect.timeoutOption("4 seconds"));

  const agreed = labelAgreement(model, book, graph, loop);

  return {
    basis: loopCountBasis(baseline),
    records: records.map((v) => {
      const preExisting =
        candidates.get(v)?.every((id) => verified.get(id)?.(v.locations) === true) === true;

      return {
        id: v.id,
        status: v.status,
        severity: v.severity,
        preExisting,
        agreedBy: preExisting ? agreed(v) : null,
      };
    }),
  };
});
