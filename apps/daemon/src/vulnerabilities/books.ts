/**
 * The Workspace's books (ADR 0146): the listing, what a selector covers, each record's home,
 * and cross-book write validation.
 */
import {
  BOOK_REFUSALS,
  bookKeyOfSweep,
  type Constellation,
  libraryLeadDismissals,
  LoopBookSummary,
  recordNumber,
  sameBook,
  type SeverityCounts,
  type Sweep,
  type SweepId,
  type TaskId,
  type Vulnerability,
  VulnerabilityBookHandle,
  VulnerabilityBookKey,
  VulnerabilityBookSummary,
  type VulnerabilityBooks,
  VulnerabilityCheckout,
  type VulnerabilityId,
  type VulnerabilityPlacement,
  VulnerabilityRefused,
  WORKSPACE_HANDLE,
  type WorkspaceId,
  type WorktreeId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { loopOf } from "../constellation/loop/model.ts";
import type { ReadModel } from "../store/model.ts";
import {
  emptyBook,
  listed,
  resolveVulnerability,
  type VulnerabilityBook,
} from "../store/vulnerabilities.ts";
import { labelAgreement } from "./labelAgreement.ts";
import {
  bookKeyOfScope,
  bookKeyString,
  compareWorktreeBooks,
  type FullBookListing,
  type KnownWorktrees,
  pageBooks,
  scopeOfBookKey,
  worktreeMetadata,
  worktreeState,
} from "./bookMetadata.ts";
import { VulnerabilityCommand } from "./commands.ts";
import {
  checkoutBook,
  checkoutOf,
  type CheckoutScope,
  countsInLoop,
  leadWorktree,
  loopBook,
  stampedHere,
  sweepInCheckout,
} from "./scope.ts";

export {
  bookKeyOfScope,
  bookKeyString,
  type BooksDiff,
  diffBookListing,
  endedGenerations,
  endedKey,
  type FullBookListing,
  type KnownWorktrees,
  pageBooks,
  sameBooksListing,
  scopeOfBookKey,
} from "./bookMetadata.ts";

export { snapshotParts } from "./parts.ts";

/** Stored rows a selector covers, with each record's placement. */
export interface SelectedBooks {
  readonly book: VulnerabilityBook;
  readonly placements: ReadonlyArray<VulnerabilityPlacement>;
}

type Refused<A> = Effect.Effect<A, VulnerabilityRefused>;

const WORKSPACE_BOOK = VulnerabilityBookKey.cases.Workspace.make({});

const bookIn = (model: ReadModel, workspaceId: WorkspaceId): VulnerabilityBook =>
  model.vulnerabilities?.get(workspaceId) ?? emptyBook;

/** Cache `checkoutOf` once per live Worktree so listing avoids repeating `lstatSync` per Sweep. */
const liveScopesFor = (
  model: ReadModel,
  workspaceId: WorkspaceId
): ReadonlyMap<WorktreeId, CheckoutScope> => {
  const scopes = new Map<WorktreeId, CheckoutScope>();
  const root = model.workspaces.get(workspaceId)?.path;

  for (const worktree of model.worktrees.values())
    if (worktree.workspaceId === workspaceId && worktree.path !== root)
      scopes.set(worktree.id, checkoutOf(model, workspaceId, worktree.id));

  return scopes;
};

/** A Sweep's book key, preserving ADR 0129's continuity rule for identity-less legacy Sweeps. */
const bookKeyOf = (
  liveScopes: ReadonlyMap<WorktreeId, CheckoutScope>,
  sweep: Sweep
): VulnerabilityBookKey => {
  if (sweep.worktreeId === undefined) return WORKSPACE_BOOK;
  const live = liveScopes.get(sweep.worktreeId);

  return live !== undefined && sweepInCheckout(sweep, live)
    ? bookKeyOfScope(live)
    : bookKeyOfSweep(sweep);
};

/** Each Sweep of `book` and the book the listing files it in (ADR 0129 continuity included). */
export const sweepHomesOf = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  book: VulnerabilityBook
): ReadonlyMap<SweepId, VulnerabilityBookKey> => {
  const liveScopes = liveScopesFor(model, workspaceId);

  return new Map(
    [...book.sweeps.values()].map((sweep) => [sweep.id, bookKeyOf(liveScopes, sweep)])
  );
};

const countOpenBySeverity = (records: ReadonlyArray<Vulnerability>): SeverityCounts => {
  const counts = { critical: 0, high: 0, medium: 0, low: 0 };

  for (const v of records) if (v.status === "open") counts[v.severity] += 1;

  return counts;
};

/** A record's home book and any other books holding it, ordered oldest credited Sweep first. */
const placementOf = (
  liveScopes: ReadonlyMap<WorktreeId, CheckoutScope>,
  all: VulnerabilityBook,
  v: Vulnerability
): VulnerabilityPlacement => {
  const ordered = [...v.credits].toSorted(
    (a, b) => recordNumber(a.sweepId) - recordNumber(b.sweepId)
  );

  const seen = new Set<string>();
  const books: Array<VulnerabilityBookKey> = [];

  for (const credit of ordered) {
    const sweep = all.sweeps.get(credit.sweepId);

    if (sweep === undefined) continue;
    const key = bookKeyOf(liveScopes, sweep);
    const id = bookKeyString(key);

    if (seen.has(id)) continue;
    seen.add(id);
    books.push(key);
  }

  const [home = WORKSPACE_BOOK, ...alsoIn] = books;

  return { vulnerabilityId: v.id, home, alsoIn };
};

/** Placements for every listed Vulnerability in `selected`, resolved against the full Workspace. */
export const placementsOf = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  all: VulnerabilityBook,
  selected: VulnerabilityBook
): ReadonlyArray<VulnerabilityPlacement> => {
  const liveScopes = liveScopesFor(model, workspaceId);

  return listed(selected).map((v) => placementOf(liveScopes, all, v));
};

const selectBookByKey = (
  liveScopes: ReadonlyMap<WorktreeId, CheckoutScope>,
  all: VulnerabilityBook,
  key: VulnerabilityBookKey
): VulnerabilityBook => {
  const target = bookKeyString(key);
  const root = VulnerabilityBookKey.guards.Workspace(key);

  const sweeps = new Map(
    [...all.sweeps].filter(([, sweep]) => bookKeyString(bookKeyOf(liveScopes, sweep)) === target)
  );

  const vulnerabilities = new Map(
    [...all.vulnerabilities].filter(
      ([, v]) =>
        (v.credits.length === 0 && root) || v.credits.some((credit) => sweeps.has(credit.sweepId))
    )
  );

  return { sweeps, vulnerabilities };
};

const loopLibrary = (
  model: ReadModel,
  graph: Constellation,
  taskId: TaskId,
  all: VulnerabilityBook
): VulnerabilityBook => {
  const worktree = leadWorktree(model, graph);
  const related = countsInLoop(model, graph, taskId);

  const scope = checkoutOf(
    model,
    graph.workspaceId,
    worktree,
    graph.leadCheckout ?? model.sessions.get(graph.leadSessionId)?.session.cwd
  );

  return loopBook(all, scope, related);
};

/** The ids every Loop of `graph` holds in its library (V-412), for its completion's list. */
export const loopLibraryIds = (
  model: ReadModel,
  graph: Constellation,
  all: VulnerabilityBook
): ReadonlySet<VulnerabilityId> =>
  new Set(
    graph.loops.flatMap((loop) => [
      ...loopLibrary(model, graph, loop.taskId, all).vulnerabilities.keys(),
    ])
  );

const CLOSED_STATES: ReadonlySet<Constellation["state"]> = new Set(["completed", "archived"]);

/**
 * Whether a Loop of an open Constellation other than `constellationId` holds `id` in its library
 * (V-406): that Loop's count would drop on a dismissal its reports, stamped for another, omit.
 */
export const heldByAnotherLoop = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  constellationId: Constellation["id"],
  id: VulnerabilityId,
  all: VulnerabilityBook
): boolean =>
  [...model.constellations.values()].some(
    ({ graph }) =>
      graph.workspaceId === workspaceId &&
      graph.id !== constellationId &&
      !CLOSED_STATES.has(graph.state) &&
      graph.loops.some((loop) =>
        loopLibrary(model, graph, loop.taskId, all).vulnerabilities.has(id)
      )
  );

const newestSweep = (sweeps: ReadonlyArray<Sweep>) =>
  sweeps.reduce<Sweep | undefined>(
    (latest, sweep) =>
      latest === undefined ||
      sweep.startedAt > latest.startedAt ||
      (sweep.startedAt === latest.startedAt && recordNumber(sweep.id) > recordNumber(latest.id))
        ? sweep
        : latest,
    undefined
  );

const oldestSweep = (sweeps: ReadonlyArray<Sweep>) =>
  sweeps.reduce<Sweep | undefined>(
    (oldest, sweep) =>
      oldest === undefined || recordNumber(sweep.id) < recordNumber(oldest.id) ? sweep : oldest,
    undefined
  );

/** Worktree ids referenced by Sweeps that are no longer in `model.worktrees`. */
/** The Worktrees any Sweep of the Workspace ran in. */
export const sweptWorktreeIds = (
  model: ReadModel,
  workspaceId: WorkspaceId
): ReadonlyArray<WorktreeId> => {
  const ids = new Set<WorktreeId>();

  for (const sweep of bookIn(model, workspaceId).sweeps.values())
    if (sweep.worktreeId !== undefined) ids.add(sweep.worktreeId);

  return [...ids];
};

/** Every book (`home` and each `alsoIn`) that holds any of `ids`, for write-budget checks. */
export const holdingBooks = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  all: VulnerabilityBook,
  ids: ReadonlyArray<VulnerabilityId>
): ReadonlyArray<{ readonly key: VulnerabilityBookKey; readonly book: VulnerabilityBook }> => {
  const liveScopes = liveScopesFor(model, workspaceId);
  const keys = new Map<string, VulnerabilityBookKey>();

  for (const id of ids) {
    const record = resolveVulnerability(all, id);

    if (record === undefined) continue;
    const placement = placementOf(liveScopes, all, record);

    for (const key of [placement.home, ...placement.alsoIn]) keys.set(bookKeyString(key), key);
  }

  return [...keys.values()].map((key) => ({ key, book: selectBookByKey(liveScopes, all, key) }));
};

const groupSweeps = (
  liveScopes: ReadonlyMap<WorktreeId, CheckoutScope>,
  all: VulnerabilityBook
) => {
  const grouped = new Map<
    string,
    { readonly key: VulnerabilityBookKey; readonly sweeps: Array<Sweep> }
  >([[bookKeyString(WORKSPACE_BOOK), { key: WORKSPACE_BOOK, sweeps: [] }]]);

  for (const sweep of all.sweeps.values()) {
    const key = bookKeyOf(liveScopes, sweep);
    const id = bookKeyString(key);
    const bucket = grouped.get(id);

    if (bucket !== undefined) bucket.sweeps.push(sweep);
    else grouped.set(id, { key, sweeps: [sweep] });
  }

  return grouped;
};

const groupByHome = (
  liveScopes: ReadonlyMap<WorktreeId, CheckoutScope>,
  all: VulnerabilityBook
) => {
  const byHome = new Map<string, Array<Vulnerability>>();

  for (const v of listed(all)) {
    const id = bookKeyString(placementOf(liveScopes, all, v).home);
    const records = byHome.get(id);

    if (records !== undefined) records.push(v);
    else byHome.set(id, [v]);
  }

  return byHome;
};

const summarizeLoops = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  all: VulnerabilityBook
): ReadonlyArray<LoopBookSummary> => {
  const entries: Array<{ readonly sortAt: string; readonly summary: LoopBookSummary }> = [];

  for (const { graph } of model.constellations.values()) {
    if (graph.workspaceId !== workspaceId) continue;

    for (const loop of graph.loops) {
      const book = loopLibrary(model, graph, loop.taskId, all);
      const records = listed(book);
      const agreedBy = labelAgreement(model, book, graph, loop.taskId);
      const counted = records.filter((v) => v.preExisting !== true || agreedBy(v) === null);

      const leadDismissed = libraryLeadDismissals(
        [...book.vulnerabilities.values()],
        graph.id
      ).filter((entry) => !entry.reopened).length;

      const title = graph.tasks.find((t) => t.id === loop.taskId)?.title ?? String(loop.taskId);

      entries.push({
        sortAt: loop.rounds.at(-1)?.startedAt ?? graph.createdAt,
        summary: new LoopBookSummary({
          constellationId: graph.id,
          constellation: graph.name,
          taskId: loop.taskId,
          title,
          round: loop.round,
          open: countOpenBySeverity(counted),
          leadDismissed,
        }),
      });
    }
  }

  entries.sort(
    (a, b) =>
      b.sortAt.localeCompare(a.sortAt) ||
      String(a.summary.constellationId).localeCompare(String(b.summary.constellationId)) ||
      String(a.summary.taskId).localeCompare(String(b.summary.taskId))
  );

  return entries.map(({ summary }) => summary);
};

/** Full unpaged books and Loops of the Workspace, ordered Workspace, live, removed/replaced. */
export const fullBookListing = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  knownWorktrees?: KnownWorktrees,
  sourceBook?: VulnerabilityBook
): FullBookListing => {
  const all = sourceBook ?? bookIn(model, workspaceId);
  const liveScopes = liveScopesFor(model, workspaceId);
  const groupedSweeps = groupSweeps(liveScopes, all);
  const byHome = groupByHome(liveScopes, all);
  const rootKey = bookKeyString(WORKSPACE_BOOK);
  const workspaceSweeps = groupedSweeps.get(rootKey)?.sweeps ?? [];
  const workspaceRecords = byHome.get(rootKey) ?? [];

  const workspaceSummary = new VulnerabilityBookSummary({
    key: WORKSPACE_BOOK,
    handle: VulnerabilityBookHandle.make(WORKSPACE_HANDLE),
    state: "live",
    path: null,
    branch: null,
    origin: null,
    removedAt: null,
    open: countOpenBySeverity(workspaceRecords),
    records: workspaceRecords.length,
    sweeps: workspaceSweeps.length,
    lastSweepAt: newestSweep(workspaceSweeps)?.startedAt ?? null,
  });

  const worktreeSummaries: Array<VulnerabilityBookSummary> = [];

  for (const [id, { key, sweeps }] of groupedSweeps) {
    if (!VulnerabilityBookKey.guards.Worktree(key)) continue;
    const first = oldestSweep(sweeps);

    if (first === undefined) continue;
    const { state, removedAt } = worktreeState(model, liveScopes, workspaceId, key);

    const { origin, path, branch } = worktreeMetadata(
      model,
      workspaceId,
      key.worktreeId,
      key.generation,
      state,
      sweeps,
      knownWorktrees
    );

    const records = byHome.get(id) ?? [];

    worktreeSummaries.push(
      new VulnerabilityBookSummary({
        key,
        handle: VulnerabilityBookHandle.make(first.id),
        state,
        path,
        branch,
        origin,
        removedAt,
        open: countOpenBySeverity(records),
        records: records.length,
        sweeps: sweeps.length,
        lastSweepAt: newestSweep(sweeps)?.startedAt ?? null,
      })
    );
  }

  worktreeSummaries.sort(compareWorktreeBooks);

  return {
    books: [workspaceSummary, ...worktreeSummaries],
    loops: summarizeLoops(model, workspaceId, all),
  };
};

/** Every book and Loop of the Workspace, paged by `cursor` up to `BOOKS_PAGE_MAX`. */
export const listBooks = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  knownWorktrees?: KnownWorktrees,
  sourceBook?: VulnerabilityBook,
  cursor?: string
): Refused<VulnerabilityBooks> =>
  pageBooks(fullBookListing(model, workspaceId, knownWorktrees, sourceBook), cursor);

const unknownCheckout = (detail: string) =>
  new VulnerabilityRefused({
    code: BOOK_REFUSALS.unknownCheckout,
    message: `${detail} is not a Vulnerability book of this Workspace`,
    fix: "Call vulnerabilities.books to list the books and Loops available in this Workspace.",
  });

/** The stored rows `checkout` covers; `E-CHECKOUT-UNKNOWN` when it names no book. */
export const selectBooks = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  checkout: VulnerabilityCheckout,
  sourceBook?: VulnerabilityBook
): Refused<SelectedBooks> => {
  const all = sourceBook ?? bookIn(model, workspaceId);
  const liveScopes = liveScopesFor(model, workspaceId);

  const wrap = (book: VulnerabilityBook): Refused<SelectedBooks> =>
    Effect.succeed({ book, placements: listed(book).map((v) => placementOf(liveScopes, all, v)) });

  return VulnerabilityCheckout.match(checkout, {
    All: () => wrap(all),
    Workspace: () => wrap(selectBookByKey(liveScopes, all, WORKSPACE_BOOK)),
    Worktree: ({ worktreeId, generation, identity }) => {
      if (generation === undefined) {
        if (identity !== undefined)
          return Effect.fail(unknownCheckout(`Worktree ${worktreeId} without a generation`));
        const live = liveScopes.get(worktreeId);

        if (live === undefined) return Effect.fail(unknownCheckout(`Worktree ${worktreeId}`));

        return wrap(checkoutBook(all, live));
      }

      const key = VulnerabilityBookKey.cases.Worktree.make({
        worktreeId,
        generation,
        identity: identity ?? null,
      });

      const live = liveScopes.get(worktreeId);
      // A Client may hold the key the live book had before its git directory was renamed.
      const isLiveKey = live !== undefined && stampedHere(scopeOfBookKey(key), live);

      const selected = selectBookByKey(liveScopes, all, isLiveKey ? bookKeyOfScope(live) : key);

      if (!isLiveKey && selected.sweeps.size === 0)
        return Effect.fail(unknownCheckout(`Worktree ${worktreeId} (generation ${generation})`));

      return wrap(selected);
    },
    Loop: ({ constellationId, taskId }) => {
      const record = model.constellations.get(constellationId);

      if (
        record === undefined ||
        record.graph.workspaceId !== workspaceId ||
        loopOf(record.graph, taskId) === undefined
      )
        return Effect.fail(unknownCheckout(`Loop ${taskId} in ${constellationId}`));

      return wrap(loopLibrary(model, record.graph, taskId, all));
    },
  });
};

/** The home book of a record anywhere in the Workspace; null when no book holds the id. */
export const homeOf = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  id: VulnerabilityId,
  sourceBook?: VulnerabilityBook
): Refused<VulnerabilityBookKey | null> => {
  const all = sourceBook ?? bookIn(model, workspaceId);
  const found = resolveVulnerability(all, id);

  if (found === undefined) return Effect.succeed(null);

  return Effect.succeed(placementOf(liveScopesFor(model, workspaceId), all, found).home);
};

/** Whether an agent may send `command` to a record whose home is another book: a fix or a proposal alone. */
export const crossBookWrite = (command: VulnerabilityCommand): Refused<void> =>
  VulnerabilityCommand.$is("Update")(command) &&
  command.evidence === null &&
  command.suggestedFix === null &&
  command.links.length === 0 &&
  (command.fix !== null || command.proposeDismissal !== null)
    ? Effect.void
    : Effect.fail(
        new VulnerabilityRefused({
          code: BOOK_REFUSALS.otherCheckout,
          message:
            "Across checkouts an agent may only record a fix or propose a dismissal; nothing else changes another book's record",
          fix: "Pass only fix or proposeDismissal on a record of another checkout, or work in the checkout that holds it.",
        })
      );

/** Structural equality for two placements, used by `watchSelected` to avoid noisy updates. */
export const samePlacement = (a: VulnerabilityPlacement, b: VulnerabilityPlacement): boolean =>
  a.vulnerabilityId === b.vulnerabilityId &&
  sameBook(a.home, b.home) &&
  a.alsoIn.length === b.alsoIn.length &&
  a.alsoIn.every((key, index) => {
    const other = b.alsoIn[index];

    return other !== undefined && sameBook(key, other);
  });
