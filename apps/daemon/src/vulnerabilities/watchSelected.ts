/**
 * Stateful `vulnerabilities.watch` feed with a `checkout` selector (ADR 0146): parted snapshots
 * within the 8 MiB budget, incremental `Changed` updates with placements, and refreshed `books`.
 */
import {
  DomainEvent,
  NotFound,
  type Sweep,
  type Vulnerability,
  type VulnerabilityBooks,
  VulnerabilityCheckout,
  VulnerabilityFeedItem,
  type VulnerabilityId,
  type VulnerabilityPlacement,
  type VulnerabilityRefused,
  type WorkspaceId,
  type Worktree,
  type WorktreeId,
} from "@polaris/protocol";
import { Effect, Predicate, Result, Schema, Stream } from "effect";
import type { EventStore } from "../store/EventStore.ts";
import { LiveItem } from "../store/hub.ts";
import type { ReadModel } from "../store/model.ts";
import { emptyBook, isVulnerabilityEvent, workspaceOf } from "../store/vulnerabilities.ts";
import {
  diffBookListing,
  fullBookListing,
  type FullBookListing,
  pageBooks,
  removedWorktreeIds,
  samePlacement,
  selectBooks,
  type SelectedBooks,
} from "./books.ts";
import {
  LIST_BUDGET_BYTES,
  measureBooksBytes,
  measureItemBytes,
  measurePlacementBytes,
} from "./listSize.ts";
import { snapshotFeedItems } from "./parts.ts";
import { checkoutOf, type CheckoutScope, sameCheckout } from "./scope.ts";

const CONSTELLATION_BOOK_EVENTS: ReadonlySet<string> = new Set([
  "ConstellationStarted",
  "TaskDeclared",
  "TaskEdited",
  "TaskCanceled",
  "AttemptStarted",
  "LoopRoundStarted",
  "LoopExited",
  "LoopStopped",
  "LoopEnded",
  "LeadTargetChanged",
  "LeadChanged",
]);

const NO_ITEMS: ReadonlyArray<VulnerabilityFeedItem> = [];

const encodeFeedItem = Schema.encodeSync(VulnerabilityFeedItem);

const CHANGED_FRAME_BYTES = Buffer.byteLength(
  JSON.stringify(
    encodeFeedItem(
      VulnerabilityFeedItem.cases.Changed.make({
        vulnerabilities: [],
        sweeps: [],
        placements: [],
      })
    )
  )
);

const BOOKS_FIELD_OVERHEAD = Buffer.byteLength(',"books":');

const emptySelection: SelectedBooks = { book: emptyBook, placements: [] };

const aboutSelected =
  (workspaceId: WorkspaceId) =>
  (item: LiveItem): boolean => {
    if (!LiveItem.$is("Event")(item)) return false;
    const { event } = item.envelope;

    if (DomainEvent.guards.WorktreeRemoved(event)) return event.workspaceId === workspaceId;

    if (DomainEvent.guards.WorktreeDetected(event))
      return event.worktree.workspaceId === workspaceId;

    if (DomainEvent.guards.WorkspaceRemoved(event)) return event.workspaceId === workspaceId;

    if (isVulnerabilityEvent(event)) return workspaceOf(event) === workspaceId;

    return CONSTELLATION_BOOK_EVENTS.has(event._tag);
  };

const changedValues = <K, V>(
  before: ReadonlyMap<K, V>,
  after: ReadonlyMap<K, V>
): ReadonlyArray<V> =>
  [...after].flatMap(([key, value]) => (before.get(key) === value ? [] : [value]));

const hasDisappeared = <K, V>(before: ReadonlyMap<K, V>, after: ReadonlyMap<K, V>): boolean => {
  for (const key of before.keys()) if (!after.has(key)) return true;

  return false;
};

const placementMapOf = (placements: ReadonlyArray<VulnerabilityPlacement>) =>
  new Map<VulnerabilityId, VulnerabilityPlacement>(
    placements.map((placement) => [placement.vulnerabilityId, placement])
  );

/** Load last-known Worktree metadata for removed Worktrees, reusing a per-stream cache. */
export const loadKnownWorktrees = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  model: ReadModel,
  workspaceId: WorkspaceId,
  cache?: Map<WorktreeId, Worktree | null>
) {
  const known = new Map<WorktreeId, Worktree>();

  for (const worktree of model.worktrees.values())
    if (worktree.workspaceId === workspaceId) {
      known.set(worktree.id, worktree);
      cache?.set(worktree.id, worktree);
    }

  for (const worktreeId of removedWorktreeIds(model, workspaceId)) {
    if (cache?.has(worktreeId) === true) {
      const cached = cache.get(worktreeId);

      if (cached !== null && cached !== undefined) known.set(worktreeId, cached);
      continue;
    }

    const loaded = yield* store
      .lastKnownWorktree(worktreeId)
      .pipe(Effect.orElseSucceed(() => null));

    cache?.set(worktreeId, loaded);

    if (loaded !== null && loaded.workspaceId === workspaceId) known.set(worktreeId, loaded);
  }

  return known;
});

const liveScopeForCheckout = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  checkout: VulnerabilityCheckout
): CheckoutScope | undefined => {
  if (!VulnerabilityCheckout.guards.Worktree(checkout) || checkout.generation !== undefined)
    return undefined;

  return checkoutOf(model, workspaceId, checkout.worktreeId);
};

interface WatchState {
  selected: SelectedBooks;
  placements: ReadonlyMap<VulnerabilityId, VulnerabilityPlacement>;
  fullBooks: FullBookListing;
  liveScope: CheckoutScope | undefined;
}

const exceedsChangedBudget = (
  vulnerabilities: ReadonlyArray<Vulnerability>,
  sweeps: ReadonlyArray<Sweep>,
  placements: ReadonlyArray<VulnerabilityPlacement>,
  books: VulnerabilityBooks | undefined,
  budget: number
): boolean => {
  let bytes = CHANGED_FRAME_BYTES;

  if (books !== undefined) bytes += BOOKS_FIELD_OVERHEAD + measureBooksBytes(books, budget);

  for (const v of vulnerabilities) {
    bytes += 1 + measureItemBytes(v, budget);

    if (bytes > budget) return true;
  }

  for (const s of sweeps) {
    bytes += 1 + measureItemBytes(s, budget);

    if (bytes > budget) return true;
  }

  for (const p of placements) {
    bytes += 1 + measurePlacementBytes(p, budget);

    if (bytes > budget) return true;
  }

  return bytes > budget;
};

const changedPlacementsOf = (
  prev: ReadonlyMap<VulnerabilityId, VulnerabilityPlacement>,
  next: ReadonlyMap<VulnerabilityId, VulnerabilityPlacement>,
  changedVulns: ReadonlyArray<Vulnerability>
): ReadonlyArray<VulnerabilityPlacement> => {
  const out = new Map<VulnerabilityId, VulnerabilityPlacement>();

  for (const v of changedVulns) {
    if (v.mergedInto !== null) continue;
    const placement = next.get(v.id);

    if (placement !== undefined) out.set(v.id, placement);
  }

  for (const [id, placement] of next) {
    const before = prev.get(id);

    if (before === undefined || !samePlacement(before, placement)) out.set(id, placement);
  }

  return [...out.values()];
};

const updateState = (
  state: WatchState,
  selected: SelectedBooks,
  placements: ReadonlyMap<VulnerabilityId, VulnerabilityPlacement>,
  fullBooks: FullBookListing,
  liveScope: CheckoutScope | undefined
) => {
  state.selected = selected;
  state.placements = placements;
  state.fullBooks = fullBooks;
  state.liveScope = liveScope;
};

const snapshotFromFull = (selected: SelectedBooks, fullBooks: FullBookListing, budget: number) =>
  Effect.flatMap(pageBooks(fullBooks), (firstPage) =>
    snapshotFeedItems(selected, firstPage, budget)
  );

const resetRemovedLive = (
  state: WatchState,
  nextFullBooks: FullBookListing,
  booksChanged: boolean,
  nextScope: CheckoutScope | undefined,
  budget: number
) => {
  const wasEmpty =
    state.selected.book.vulnerabilities.size === 0 && state.selected.book.sweeps.size === 0;

  updateState(state, emptySelection, new Map(), nextFullBooks, nextScope);

  return wasEmpty && !booksChanged
    ? Effect.succeed(NO_ITEMS)
    : snapshotFromFull(emptySelection, nextFullBooks, budget);
};

const diffUpdate = (
  state: WatchState,
  nextSelected: SelectedBooks,
  nextFullBooks: FullBookListing,
  nextScope: CheckoutScope | undefined,
  budget: number
): Effect.Effect<ReadonlyArray<VulnerabilityFeedItem>, VulnerabilityRefused> => {
  const nextPlacements = placementMapOf(nextSelected.placements);
  const booksDiff = diffBookListing(state.fullBooks, nextFullBooks);

  const scopeReset =
    state.liveScope !== undefined &&
    nextScope !== undefined &&
    !sameCheckout(state.liveScope, nextScope);

  const needsSnapshot =
    scopeReset ||
    booksDiff.kind === "reset" ||
    hasDisappeared(state.selected.book.vulnerabilities, nextSelected.book.vulnerabilities) ||
    hasDisappeared(state.selected.book.sweeps, nextSelected.book.sweeps);

  if (needsSnapshot) {
    updateState(state, nextSelected, nextPlacements, nextFullBooks, nextScope);

    return snapshotFromFull(nextSelected, nextFullBooks, budget);
  }

  const vulnerabilities = changedValues(
    state.selected.book.vulnerabilities,
    nextSelected.book.vulnerabilities
  );

  const sweeps = changedValues(state.selected.book.sweeps, nextSelected.book.sweeps);
  const placements = changedPlacementsOf(state.placements, nextPlacements, vulnerabilities);

  updateState(state, nextSelected, nextPlacements, nextFullBooks, nextScope);

  const books = booksDiff.kind === "delta" ? booksDiff.delta : undefined;

  if (
    vulnerabilities.length === 0 &&
    sweeps.length === 0 &&
    placements.length === 0 &&
    books === undefined
  )
    return Effect.succeed(NO_ITEMS);

  if (exceedsChangedBudget(vulnerabilities, sweeps, placements, books, budget))
    return snapshotFromFull(nextSelected, nextFullBooks, budget);

  const item =
    books === undefined
      ? VulnerabilityFeedItem.cases.Changed.make({ vulnerabilities, sweeps, placements })
      : VulnerabilityFeedItem.cases.Changed.make({ vulnerabilities, sweeps, placements, books });

  return Effect.succeed([item]);
};

/** `vulnerabilities.watch` with `checkout`: parted snapshots within `budget`, then incremental updates. */
export const watchSelectedBooks = (
  store: EventStore["Service"],
  workspaceId: WorkspaceId,
  checkout: VulnerabilityCheckout,
  budget: number = LIST_BUDGET_BYTES
): Stream.Stream<VulnerabilityFeedItem, NotFound | VulnerabilityRefused> =>
  Stream.unwrap(
    Effect.gen(function* () {
      // Subscribe before reading, so nothing committed in between is missed.
      const live = yield* store.subscribe({
        filter: aboutSelected(workspaceId),
        includeConstellation: true,
      });

      const model = yield* store.model;

      if (!model.workspaces.has(workspaceId))
        return yield* new NotFound({ what: "Workspace", id: workspaceId });

      const cache = new Map<WorktreeId, Worktree | null>();
      const known = yield* loadKnownWorktrees(store, model, workspaceId, cache);
      const initialSelected = yield* selectBooks(model, workspaceId, checkout);
      const initialFullBooks = fullBookListing(model, workspaceId, known);
      const firstItems = yield* snapshotFromFull(initialSelected, initialFullBooks, budget);

      const state: WatchState = {
        selected: initialSelected,
        placements: placementMapOf(initialSelected.placements),
        fullBooks: initialFullBooks,
        liveScope: liveScopeForCheckout(model, workspaceId, checkout),
      };

      const step = Effect.fnUntraced(function* () {
        const nextModel = yield* store.model;

        if (!nextModel.workspaces.has(workspaceId)) return NO_ITEMS;
        const nextKnown = yield* loadKnownWorktrees(store, nextModel, workspaceId, cache);
        const nextFullBooks = fullBookListing(nextModel, workspaceId, nextKnown);
        const nextScope = liveScopeForCheckout(nextModel, workspaceId, checkout);
        const outcome = yield* Effect.result(selectBooks(nextModel, workspaceId, checkout));

        if (Result.isFailure(outcome)) {
          // A live Worktree watched without generation was removed: reset to an empty snapshot.
          if (
            Predicate.isTagged(outcome.failure, "VulnerabilityRefused") &&
            state.liveScope !== undefined
          ) {
            const changed = diffBookListing(state.fullBooks, nextFullBooks).kind !== "unchanged";

            return yield* resetRemovedLive(state, nextFullBooks, changed, nextScope, budget);
          }

          return yield* outcome.failure;
        }

        return yield* diffUpdate(state, outcome.success, nextFullBooks, nextScope, budget);
      });

      const updates = live.pipe(
        Stream.mapEffect(() => step()),
        Stream.flatMap((items) => Stream.fromIterable(items))
      );

      return Stream.concat(Stream.fromIterable(firstItems), updates);
    })
  );
