/**
 * A Workspace's Vulnerability books (ADR 0146): which checkout the view reads, the picker's
 * entries from the Daemon's listing, and the words for a record's own book.
 */
import {
  type LoopBookSummary,
  openAtOrAbove,
  type SeverityCounts,
  VulnerabilityBookKey,
  type VulnerabilityBookSummary,
  VulnerabilityCheckout,
  type VulnerabilityPlacement,
} from "@polaris/protocol";
import { Match } from "effect";

export const ALL_CHECKOUTS: VulnerabilityCheckout = VulnerabilityCheckout.cases.All.make({});

/** A book key as a string: `workspace`, or the Worktree, generation and marker. */
export const bookId = (key: VulnerabilityBookKey): string =>
  VulnerabilityBookKey.guards.Workspace(key)
    ? "workspace"
    : `worktree:${key.worktreeId}:${key.generation}:${key.identity ?? ""}`;

/** A selector as a string, for slots and the picker's values. */
export const checkoutId = (checkout: VulnerabilityCheckout): string =>
  Match.valueTags(checkout, {
    All: () => "all",
    Workspace: () => "workspace",
    Worktree: (w) =>
      w.generation === undefined
        ? `worktree:${w.worktreeId}`
        : `worktree:${w.worktreeId}:${w.generation}:${w.identity ?? ""}`,
    Loop: (l) => `loop:${l.constellationId}:${l.taskId}`,
  });

/** The selector that reads exactly one listed book. */
export const checkoutOf = (key: VulnerabilityBookKey): VulnerabilityCheckout =>
  VulnerabilityBookKey.guards.Workspace(key)
    ? VulnerabilityCheckout.cases.Workspace.make({})
    : VulnerabilityCheckout.cases.Worktree.make({
        worktreeId: key.worktreeId,
        generation: key.generation,
        identity: key.identity,
      });

/** Open records at any Severity. */
export const openTotal = (open: SeverityCounts) => openAtOrAbove(open, "low");

/** The last segment of a path, for a Worktree the Host never learned a branch of. */
const tail = (path: string) => path.split("/").findLast((p) => p !== "") ?? path;

/** "workspace directory", or the Worktree's branch (else its folder, else its id). */
export const bookName = (book: VulnerabilityBookSummary): string =>
  VulnerabilityBookKey.guards.Workspace(book.key)
    ? "workspace directory"
    : (book.branch ?? (book.path === null ? book.key.worktreeId : tail(book.path)));

export const stateWord = (book: Pick<VulnerabilityBookSummary, "state">): string | null =>
  Match.value(book.state).pipe(
    Match.when("live", () => null),
    Match.when("removed", () => "removed"),
    Match.when("replaced", () => "replaced"),
    Match.exhaustive
  );

export type PickerEntry =
  | {
      readonly kind: "all";
      readonly id: string;
      readonly checkout: VulnerabilityCheckout;
      readonly open: number;
    }
  | {
      readonly kind: "book";
      readonly id: string;
      readonly checkout: VulnerabilityCheckout;
      readonly book: VulnerabilityBookSummary;
      readonly open: number;
    }
  | {
      readonly kind: "loop";
      readonly id: string;
      readonly checkout: VulnerabilityCheckout;
      readonly loop: LoopBookSummary;
      readonly open: number;
    };

export interface PickerGroup {
  /** Stable across renders and unique, unlike a heading two Constellations can share. */
  readonly key: string;
  readonly heading: string;
  readonly entries: ReadonlyArray<PickerEntry>;
}

const bookEntry = (book: VulnerabilityBookSummary): PickerEntry => {
  const checkout = checkoutOf(book.key);

  return { kind: "book", id: checkoutId(checkout), checkout, book, open: openTotal(book.open) };
};

const loopEntry = (loop: LoopBookSummary): PickerEntry => {
  const checkout = VulnerabilityCheckout.cases.Loop.make({
    constellationId: loop.constellationId,
    taskId: loop.taskId,
  });

  return { kind: "loop", id: checkoutId(checkout), checkout, loop, open: openTotal(loop.open) };
};

/** Removed books under their Constellation, in the listing's order; a book no Constellation made last. */
const removedGroups = (removed: ReadonlyArray<VulnerabilityBookSummary>): PickerGroup[] => {
  const groups = new Map<string, { key: string; heading: string; entries: PickerEntry[] }>();

  for (const book of removed) {
    const key = book.origin?.constellationId ?? "";

    const heading =
      book.origin === null ? "Removed worktrees" : `Removed · ${book.origin.constellation}`;

    const group = groups.get(key) ?? { key: `removed:${key}`, heading, entries: [] };

    group.entries.push(bookEntry(book));
    groups.set(key, group);
  }

  return [...groups.entries()]
    .toSorted(([a], [b]) => Number(a === "") - Number(b === ""))
    .map(([, g]) => g);
};

/**
 * The picker: all checkouts, the Workspace directory, live Worktrees, removed or replaced
 * books under their Constellation, then Loops. Empty groups are left out.
 */
export const pickerGroups = (listing: BookListing): ReadonlyArray<PickerGroup> => {
  const all = listing.books.reduce((n, b) => n + openTotal(b.open), 0);
  const workspace = listing.books.filter((b) => VulnerabilityBookKey.guards.Workspace(b.key));

  const live = listing.books.filter(
    (b) => VulnerabilityBookKey.guards.Worktree(b.key) && b.state === "live"
  );

  const gone = listing.books.filter(
    (b) => VulnerabilityBookKey.guards.Worktree(b.key) && b.state !== "live"
  );

  return [
    {
      key: "checkouts",
      heading: "Checkouts",
      entries: [
        { kind: "all", id: "all", checkout: ALL_CHECKOUTS, open: all } as const,
        ...workspace.map(bookEntry),
      ],
    },
    { key: "worktrees", heading: "Worktrees", entries: live.map(bookEntry) },
    ...removedGroups(gone),
    { key: "loops", heading: "Loops", entries: listing.loops.map(loopEntry) },
  ].filter((g) => g.entries.length > 0);
};

/** The most entries the picker renders at once; a narrower filter shows the rest. */
export const PICKER_SHOWN_MAX = 200;

/** Each entry's words for the filter: its name, branch, path, Constellation and handle. */
export const entryWords = (entry: PickerEntry) =>
  Match.value(entry).pipe(
    Match.discriminatorsExhaustive("kind")({
      all: () => "all checkouts",
      book: ({ book }) =>
        [
          VulnerabilityBookKey.guards.Workspace(book.key) ? "workspace directory" : bookName(book),
          book.path,
          book.origin?.constellation,
          book.handle,
          book.state,
        ]
          .filter((x) => x != null)
          .join(" "),
      loop: ({ loop }) => `loop ${loop.title} ${loop.constellation}`,
    })
  );

/**
 * The groups whose entries hold every word of `query`, at most `max` entries in all (the list
 * isn't virtualized); `hidden` counts the matches left out.
 */
export const filterPicker = (
  groups: ReadonlyArray<PickerGroup>,
  query: string,
  max = PICKER_SHOWN_MAX
) => {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w !== "");

  const matches = (e: PickerEntry) => {
    const text = entryWords(e).toLowerCase();

    return words.every((w) => text.includes(w));
  };

  let room = max;
  let hidden = 0;
  const shown: PickerGroup[] = [];

  for (const group of groups) {
    const found = group.entries.filter(matches);
    const kept = found.slice(0, room);

    room -= kept.length;
    hidden += found.length - kept.length;

    if (kept.length > 0) shown.push({ ...group, entries: kept });
  }

  return { groups: shown, hidden };
};

/** A Constellation's name as the listing knows it, from its Loops or its Worktrees' books. */
export const constellationNameIn = (listing: BookListing | null, constellationId: string) =>
  listing?.loops.find((l) => l.constellationId === constellationId)?.constellation ??
  listing?.books.find((b) => b.origin?.constellationId === constellationId)?.origin
    ?.constellation ??
  null;

/** The listed book for `key`, when the listing has it. */
export const findBook = (listing: BookListing | null, key: VulnerabilityBookKey) =>
  listing?.books.find((b) => bookId(b.key) === bookId(key)) ?? null;

/** What the picker's button says for the current selection. */
export const selectionLabel = (
  checkout: VulnerabilityCheckout,
  listing: BookListing | null
): string =>
  Match.valueTags(checkout, {
    All: () => "All checkouts",
    Workspace: () => "Workspace directory",
    Worktree: (w) => {
      const book = listing?.books.find(
        (b) => checkoutId(checkoutOf(b.key)) === checkoutId(checkout)
      );

      return book === undefined ? `Worktree ${w.worktreeId}` : `Worktree ${bookName(book)}`;
    },
    Loop: (l) => {
      const loop = listing?.loops.find(
        (x) => x.constellationId === l.constellationId && x.taskId === l.taskId
      );

      return loop === undefined ? `Loop ${l.taskId}` : `Loop ${loop.title}`;
    },
  });

/** The book a selection names, when it is exactly one listed book. */
export const selectedBook = (
  checkout: VulnerabilityCheckout,
  listing: BookListing | null
): VulnerabilityBookSummary | null =>
  VulnerabilityCheckout.guards.Workspace(checkout) ||
  VulnerabilityCheckout.guards.Worktree(checkout)
    ? (listing?.books.find((b) => checkoutId(checkoutOf(b.key)) === checkoutId(checkout)) ??
      (VulnerabilityCheckout.guards.Worktree(checkout) && checkout.generation === undefined
        ? (listing?.books.find(
            (b) =>
              VulnerabilityBookKey.guards.Worktree(b.key) &&
              b.key.worktreeId === checkout.worktreeId &&
              b.state === "live"
          ) ?? null)
        : null))
    : null;

/** A row's checkout: its home book's name and state word. */
export interface CheckoutName {
  readonly name: string;
  /** "removed" or "replaced"; null for a live book. */
  readonly state: string | null;
}

export const checkoutName = (
  placement: VulnerabilityPlacement | undefined,
  listing: BookListing | null
): CheckoutName | null => {
  if (placement === undefined) return null;
  const book = findBook(listing, placement.home);

  if (book !== null) return { name: bookName(book), state: stateWord(book) };

  return VulnerabilityBookKey.guards.Workspace(placement.home)
    ? { name: "workspace directory", state: null }
    : { name: `worktree ${placement.home.worktreeId}`, state: null };
};

/**
 * The listing as this Client holds it: every page and delta put in place by key. Plain, since
 * it may hold more than one answer's `BOOKS_PAGE_MAX`.
 */
export interface BookListing {
  readonly books: ReadonlyArray<VulnerabilityBookSummary>;
  readonly loops: ReadonlyArray<LoopBookSummary>;
  readonly booksTotal?: number | undefined;
  readonly loopsTotal?: number | undefined;
}

const loopKey = (loop: Pick<LoopBookSummary, "constellationId" | "taskId">) =>
  `${loop.constellationId}\u0000${loop.taskId}`;

/** A book's or a Loop's key in a listing, the two never colliding. */
export const entryKeyOf = (entry: VulnerabilityBookSummary | LoopBookSummary) =>
  "key" in entry ? `book:${bookId(entry.key)}` : `loop:${loopKey(entry)}`;

/**
 * `page` put in place by key over `held` (ADR 0146): a feed's `Changed.books` is a delta and a
 * listing comes a page at a time, so neither ever shrinks what is held. New entries go last.
 */
export const mergeListing = (held: BookListing | null, page: BookListing): BookListing => {
  if (held === null) return page;
  const books = new Map(held.books.map((b) => [bookId(b.key), b]));
  const loops = new Map(held.loops.map((l) => [loopKey(l), l]));

  for (const b of page.books) books.set(bookId(b.key), b);

  for (const l of page.loops) loops.set(loopKey(l), l);

  return {
    books: [...books.values()],
    loops: [...loops.values()],
    booksTotal: page.booksTotal ?? held.booksTotal,
    loopsTotal: page.loopsTotal ?? held.loopsTotal,
  };
};

/** Books and Loops the Daemon counts that the held listing doesn't have yet. */
export const unlisted = (listing: BookListing) =>
  Math.max(0, (listing.booksTotal ?? 0) - listing.books.length) +
  Math.max(0, (listing.loopsTotal ?? 0) - listing.loops.length);
