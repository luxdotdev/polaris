/**
 * Book listing metadata, paging and delta diffing for `books.ts` (ADR 0146).
 */
import {
  type Attempt,
  BOOKS_PAGE_MAX,
  type BookOrigin,
  type Constellation,
  LoopBookSummary,
  sameBook,
  type SeverityCounts,
  type Sweep,
  VulnerabilityBookKey,
  type VulnerabilityBookState,
  type VulnerabilityBookSummary,
  VulnerabilityBooks,
  VulnerabilityRefused,
  type WorkspaceId,
  type Worktree,
  type WorktreeId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { worktreeIdFor } from "../engine/decider.ts";
import type { ReadModel } from "../store/model.ts";
import { type CheckoutScope, leadWorktree } from "./scope.ts";

/** Canonical map key for a `VulnerabilityBookKey`: bijective, handles arbitrary strings. */
export const bookKeyString = (key: VulnerabilityBookKey): string =>
  VulnerabilityBookKey.match(key, {
    Workspace: () => "",
    Worktree: ({ worktreeId, generation, identity }) =>
      JSON.stringify([worktreeId, generation, identity]),
  });

/** The `VulnerabilityBookKey` of a live `CheckoutScope`. */
export const bookKeyOfScope = (scope: CheckoutScope): VulnerabilityBookKey =>
  scope.worktreeId === undefined
    ? VulnerabilityBookKey.cases.Workspace.make({})
    : VulnerabilityBookKey.cases.Worktree.make({
        worktreeId: scope.worktreeId,
        generation: scope.checkoutGeneration ?? 0,
        identity: scope.checkoutIdentity ?? null,
      });

/** A listed book as the checkout it was, without reading the disk. */
export const scopeOfBookKey = (key: VulnerabilityBookKey): CheckoutScope =>
  VulnerabilityBookKey.match(key, {
    Workspace: () => ({}),
    Worktree: ({ worktreeId, generation, identity }) =>
      identity === null
        ? { worktreeId, checkoutGeneration: generation }
        : { worktreeId, checkoutGeneration: generation, checkoutIdentity: identity },
  });

const removalsOf = (model: ReadModel, workspaceId: WorkspaceId, worktreeId: WorktreeId) =>
  model.worktreeGenerations?.get(workspaceId)?.get(worktreeId) ?? [];

/** The key of a Worktree generation that a removal ended, in a `KnownWorktrees` map. */
export const endedKey = (worktreeId: WorktreeId, generation: number) =>
  `${worktreeId}@${generation}`;

/** Each ended generation's last `WorktreeDetected`, by `endedKey`. */
export type KnownWorktrees = ReadonlyMap<string, Worktree>;

/** Every generation of `worktreeId` a removal ended, with that removal's sequence. */
export const endedGenerations = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  worktreeId: WorktreeId
): ReadonlyArray<{ readonly generation: number; readonly endedAt: number }> =>
  removalsOf(model, workspaceId, worktreeId).map((removal, n, all) => ({
    generation: n === 0 ? 0 : all[n - 1]!.sequence,
    endedAt: removal.sequence,
  }));

export const liveWorktreeOf = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  worktreeId: WorktreeId
): Worktree | undefined => {
  const worktree = model.worktrees.get(worktreeId);
  const root = model.workspaces.get(workspaceId)?.path;

  return worktree !== undefined && worktree.workspaceId === workspaceId && worktree.path !== root
    ? worktree
    : undefined;
};

interface BookMetadata {
  readonly origin: BookOrigin | null;
  readonly path: string | null;
  readonly branch: string | null;
}

const generationAt = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  worktreeId: WorktreeId,
  at: string
) =>
  removalsOf(model, workspaceId, worktreeId).findLast(({ removedAt }) => removedAt < at)
    ?.sequence ?? 0;

const attemptWorktreeId = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  attempt: Attempt
): WorktreeId | undefined => {
  const root = model.workspaces.get(workspaceId)?.path;

  if (attempt.worktree === root) return undefined;

  for (const worktree of model.worktrees.values())
    if (worktree.workspaceId === workspaceId && worktree.path === attempt.worktree)
      return worktree.id;

  return worktreeIdFor(attempt.worktree);
};

const matchingAttempt = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  worktreeId: WorktreeId,
  generation: number,
  sweeps: ReadonlyArray<Sweep>
): { readonly graph: Constellation; readonly attempt: Attempt } | undefined => {
  const sessions = new Set(sweeps.flatMap((s) => (s.sessionId === null ? [] : [s.sessionId])));
  const matches: Array<{ readonly graph: Constellation; readonly attempt: Attempt }> = [];

  for (const { graph } of model.constellations.values()) {
    if (graph.workspaceId !== workspaceId) continue;

    for (const attempt of graph.attempts)
      if (
        attemptWorktreeId(model, workspaceId, attempt) === worktreeId &&
        generationAt(model, workspaceId, worktreeId, attempt.startedAt) === generation
      )
        matches.push({ graph, attempt });
  }

  const bySession = matches
    .filter(({ attempt }) => sessions.has(attempt.sessionId))
    .toSorted((a, b) => b.attempt.startedAt.localeCompare(a.attempt.startedAt));

  if (bySession[0] !== undefined) return bySession[0];

  return matches.toSorted((a, b) => b.attempt.startedAt.localeCompare(a.attempt.startedAt))[0];
};

const originFromSweeps = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  sweeps: ReadonlyArray<Sweep>
): BookOrigin | null => {
  for (const sweep of sweeps) {
    if (sweep.pairing != null) {
      const graph = model.constellations.get(sweep.pairing.constellationId)?.graph;

      if (graph?.workspaceId === workspaceId)
        return {
          constellationId: graph.id,
          constellation: graph.name,
          taskId: sweep.pairing.worker,
        };
    }

    if (sweep.loopOrigin != null) {
      const graph = model.constellations.get(sweep.loopOrigin.constellationId)?.graph;

      if (graph?.workspaceId === workspaceId)
        return {
          constellationId: graph.id,
          constellation: graph.name,
          taskId: sweep.loopOrigin.taskId,
        };
    }
  }

  return null;
};

const leadOrigin = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  worktreeId: WorktreeId,
  generation: number
): BookMetadata | undefined => {
  for (const { graph } of model.constellations.values()) {
    if (graph.workspaceId !== workspaceId) continue;

    if (
      leadWorktree(model, graph) === worktreeId &&
      generationAt(model, workspaceId, worktreeId, graph.createdAt) === generation
    )
      return {
        origin: { constellationId: graph.id, constellation: graph.name, taskId: null },
        path: graph.leadCheckout ?? null,
        branch: graph.leadBranch ?? null,
      };
  }

  return undefined;
};

const sessionCwdFor = (
  model: ReadModel,
  worktreeId: WorktreeId,
  sweeps: ReadonlyArray<Sweep>
): string | null => {
  for (const sweep of sweeps) {
    if (sweep.sessionId === null) continue;
    const session = model.sessions.get(sweep.sessionId)?.session;

    if (session?.worktreeId === worktreeId) return session.cwd;
  }

  return null;
};

export const worktreeMetadata = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  worktreeId: WorktreeId,
  generation: number,
  state: VulnerabilityBookState,
  sweeps: ReadonlyArray<Sweep>,
  knownWorktrees?: KnownWorktrees
): BookMetadata => {
  const ended = removalsOf(model, workspaceId, worktreeId).some((r) => r.sequence > generation);
  // A generation a removal ended keeps what it had: the live Worktree is a later one.
  const live = ended ? undefined : liveWorktreeOf(model, workspaceId, worktreeId);
  const rawKnown = knownWorktrees?.get(endedKey(worktreeId, generation));
  const known = rawKnown?.workspaceId === workspaceId ? rawKnown : undefined;
  const matched = matchingAttempt(model, workspaceId, worktreeId, generation, sweeps);

  const lead =
    matched === undefined ? leadOrigin(model, workspaceId, worktreeId, generation) : undefined;

  const origin: BookOrigin | null =
    matched !== undefined
      ? {
          constellationId: matched.graph.id,
          constellation: matched.graph.name,
          taskId: matched.attempt.taskId,
        }
      : (originFromSweeps(model, workspaceId, sweeps) ?? lead?.origin ?? null);

  const path =
    live?.path ??
    matched?.attempt.worktree ??
    lead?.path ??
    known?.path ??
    sessionCwdFor(model, worktreeId, sweeps);

  const branch =
    state === "live"
      ? (live?.branch ?? matched?.attempt.branch ?? known?.branch ?? lead?.branch ?? null)
      : (matched?.attempt.branch ?? known?.branch ?? lead?.branch ?? live?.branch ?? null);

  return { origin, path, branch };
};

interface WorktreeBookState {
  readonly state: VulnerabilityBookState;
  readonly removedAt: string | null;
}

export const worktreeState = (
  model: ReadModel,
  liveScopes: ReadonlyMap<WorktreeId, CheckoutScope>,
  workspaceId: WorkspaceId,
  key: Extract<VulnerabilityBookKey, { readonly _tag: "Worktree" }>
): WorktreeBookState => {
  const live = liveScopes.get(key.worktreeId);

  if (live !== undefined)
    return sameBook(key, bookKeyOfScope(live))
      ? { state: "live", removedAt: null }
      : { state: "replaced", removedAt: null };

  const removal = removalsOf(model, workspaceId, key.worktreeId).find(
    (entry) => entry.sequence > key.generation
  );

  return { state: "removed", removedAt: removal?.removedAt ?? null };
};

/** Live Worktree books first, then removed/replaced ones, each group newest Sweep first. */
export const compareWorktreeBooks = (
  a: VulnerabilityBookSummary,
  b: VulnerabilityBookSummary
): number => {
  const rank = (state: VulnerabilityBookState) => (state === "live" ? 0 : 1);
  const byState = rank(a.state) - rank(b.state);

  if (byState !== 0) return byState;
  const byTime = (b.lastSweepAt ?? "").localeCompare(a.lastSweepAt ?? "");

  if (byTime !== 0) return byTime;

  return bookKeyString(b.key).localeCompare(bookKeyString(a.key));
};

/** Full unpaged listing of books and Loops, used to page `vulnerabilities.books` and diff feeds. */
export interface FullBookListing {
  readonly books: ReadonlyArray<VulnerabilityBookSummary>;
  readonly loops: ReadonlyArray<LoopBookSummary>;
}

const BOOKS_CURSOR_PATTERN = /^b:(\d+):l:(\d+)$/;

/** Slice a full listing into one `BOOKS_PAGE_MAX`-bounded page with totals and `next`. */
export const pageBooks = (
  listing: FullBookListing,
  cursor?: string,
  pageSize: number = BOOKS_PAGE_MAX
): Effect.Effect<VulnerabilityBooks, VulnerabilityRefused> => {
  let bookOffset = 0;
  let loopOffset = 0;

  if (cursor !== undefined) {
    const match = BOOKS_CURSOR_PATTERN.exec(cursor);

    if (match === null)
      return Effect.fail(
        new VulnerabilityRefused({
          code: "E-CURSOR",
          message: `Invalid books cursor "${cursor}"`,
          fix: "Pass the `next` cursor returned by the previous vulnerabilities.books call, or omit cursor to start from page 1.",
        })
      );

    bookOffset = Number(match[1]);
    loopOffset = Number(match[2]);
  }

  const books = listing.books.slice(bookOffset, bookOffset + pageSize);
  const loops = listing.loops.slice(loopOffset, loopOffset + pageSize);
  const nextBook = Math.min(listing.books.length, bookOffset + books.length);
  const nextLoop = Math.min(listing.loops.length, loopOffset + loops.length);
  const hasMore = nextBook < listing.books.length || nextLoop < listing.loops.length;

  return Effect.succeed(
    new VulnerabilityBooks({
      books,
      loops,
      booksTotal: listing.books.length,
      loopsTotal: listing.loops.length,
      next: hasMore ? `b:${nextBook}:l:${nextLoop}` : null,
    })
  );
};

export type BooksDiff =
  | { readonly kind: "unchanged" }
  | { readonly kind: "reset" }
  | { readonly kind: "delta"; readonly delta: VulnerabilityBooks };

const loopKey = (loop: LoopBookSummary) => `${loop.constellationId}:${loop.taskId}`;

const sameCounts = (a: SeverityCounts, b: SeverityCounts) =>
  a.critical === b.critical && a.high === b.high && a.medium === b.medium && a.low === b.low;

const sameOrigin = (a: BookOrigin | null, b: BookOrigin | null) =>
  a === null || b === null
    ? a === b
    : a.constellationId === b.constellationId &&
      a.constellation === b.constellation &&
      a.taskId === b.taskId;

const sameBookSummary = (a: VulnerabilityBookSummary, b: VulnerabilityBookSummary) =>
  sameBook(a.key, b.key) &&
  a.handle === b.handle &&
  a.state === b.state &&
  a.path === b.path &&
  a.branch === b.branch &&
  sameOrigin(a.origin, b.origin) &&
  a.removedAt === b.removedAt &&
  sameCounts(a.open, b.open) &&
  a.records === b.records &&
  a.sweeps === b.sweeps &&
  a.lastSweepAt === b.lastSweepAt;

const sameLoopSummary = (a: LoopBookSummary, b: LoopBookSummary) =>
  a.constellationId === b.constellationId &&
  a.constellation === b.constellation &&
  a.taskId === b.taskId &&
  a.title === b.title &&
  a.round === b.round &&
  sameCounts(a.open, b.open) &&
  a.leadDismissed === b.leadDismissed;

/** Structural equality for two book listings, used in tests and feed diffs. */
export const sameBooksListing = (a: VulnerabilityBooks, b: VulnerabilityBooks): boolean =>
  a.books.length === b.books.length &&
  a.loops.length === b.loops.length &&
  a.books.every((book, index) => {
    const other = b.books[index];

    return other !== undefined && sameBookSummary(book, other);
  }) &&
  a.loops.every((loop, index) => {
    const other = b.loops[index];

    return other !== undefined && sameLoopSummary(loop, other);
  });

/** Delta between two full listings for `Changed.books`: new or changed entries, new totals, no `next`. */
export const diffBookListing = (
  before: FullBookListing,
  after: FullBookListing,
  pageSize: number = BOOKS_PAGE_MAX
): BooksDiff => {
  const prevBooks = new Map(before.books.map((book) => [bookKeyString(book.key), book]));
  const nextBookKeys = new Set(after.books.map((book) => bookKeyString(book.key)));

  for (const key of prevBooks.keys()) if (!nextBookKeys.has(key)) return { kind: "reset" };

  const prevLoops = new Map(before.loops.map((loop) => [loopKey(loop), loop]));
  const nextLoopKeys = new Set(after.loops.map(loopKey));

  for (const key of prevLoops.keys()) if (!nextLoopKeys.has(key)) return { kind: "reset" };

  const changedBooks = after.books.filter((book) => {
    const prev = prevBooks.get(bookKeyString(book.key));

    return prev === undefined || !sameBookSummary(prev, book);
  });

  const changedLoops = after.loops.filter((loop) => {
    const prev = prevLoops.get(loopKey(loop));

    return prev === undefined || !sameLoopSummary(prev, loop);
  });

  if (changedBooks.length === 0 && changedLoops.length === 0) return { kind: "unchanged" };

  if (changedBooks.length > pageSize || changedLoops.length > pageSize) return { kind: "reset" };

  return {
    kind: "delta",
    delta: new VulnerabilityBooks({
      books: changedBooks,
      loops: changedLoops,
      booksTotal: after.books.length,
      loopsTotal: after.loops.length,
    }),
  };
};
