/**
 * A `VulnerabilitiesApi` over in-memory records, as the Daemon answers (ADR 0146): a Snapshot in
 * parts for the selected books, then a Changed per dismiss or reopen. It records every change.
 */
import {
  BOOKS_PAGE_MAX,
  LeadDismissalRecord,
  Actor,
  Dismissal,
  NO_OPEN,
  type SeverityCounts,
  type Sweep,
  type Vulnerability,
  VulnerabilityBookKey,
  VulnerabilityBooks,
  VulnerabilityBookSummary,
  type VulnerabilityCheckout,
  VulnerabilityFeedItem,
  type VulnerabilityId,
  VulnerabilityList,
  type VulnerabilityPlacement,
  bookKeyOfSweep,
  LoopBookSummary,
} from "@polaris/protocol";
import { Match } from "effect";
import type { IpcError } from "../../../../shared/api.ts";
import type { DismissInput, ReopenInput, VulnerabilitiesApi, Watch } from "../data/api.ts";
import { bookId, checkoutId } from "../model/books.ts";
import { WORKSPACE_KEY } from "./books.ts";
import { fixtureSweeps, fixtureVulnerabilities, patchVulnerability } from "./records.ts";

export interface FixtureApi extends VulnerabilitiesApi {
  readonly dismissed: ReadonlyArray<DismissInput>;
  readonly reopened: ReadonlyArray<ReopenInput>;
  /** Every selector a watch was opened with, in order; null for one without books. */
  readonly watched: ReadonlyArray<VulnerabilityCheckout | null>;
  /** The Daemon's books change: every watch with a selector gets a new snapshot, as D1 resets. */
  readonly relist: (books: FixtureBooks) => void;
}

export interface FixtureRecords {
  readonly vulnerabilities: ReadonlyArray<Vulnerability>;
  readonly sweeps: ReadonlyArray<Sweep>;
}

/** A listed book before its counts, which the fixture works out from the records. */
export type ListedBook = Omit<typeof VulnerabilityBookSummary.Type, "open" | "records">;

export type ListedLoop = Omit<typeof LoopBookSummary.Type, "open" | "leadDismissed">;

export interface FixtureBooks {
  /** The listed books, in the Daemon's order. */
  readonly books: ReadonlyArray<ListedBook>;
  readonly loops: ReadonlyArray<ListedLoop>;
  /** Records whose home is not the Workspace directory. */
  readonly homes: ReadonlyArray<readonly [number, VulnerabilityBookKey]>;
}

export interface FixtureOptions {
  readonly books?: FixtureBooks;
  /** Records per Snapshot part; one part when left out. */
  readonly partSize?: number;
  /** Books and Loops per page of the listing; the Daemon's 100 when left out. */
  readonly pageSize?: number;
  /** Selectors (`checkoutId`) whose watch ends with this error before any item. */
  readonly failing?: ReadonlyMap<string, IpcError>;
}

const DEFAULT_BOOKS: FixtureBooks = {
  books: [
    {
      key: WORKSPACE_KEY,
      handle: "workspace",
      state: "live",
      path: null,
      branch: null,
      origin: null,
      removedAt: null,
      sweeps: 0,
      lastSweepAt: null,
    },
  ],
  loops: [],
  homes: [],
};

const countOpen = (records: ReadonlyArray<Vulnerability>): SeverityCounts => {
  const open = { ...NO_OPEN };

  for (const v of records) if (v.status === "open") open[v.severity] += 1;

  return open;
};

const chunks = <A>(items: ReadonlyArray<A>, size: number): ReadonlyArray<ReadonlyArray<A>> => {
  if (items.length <= size) return [items];

  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size)
  );
};

const refused = (message: string) => ({ ok: false as const, error: { code: "NotFound", message } });

export const fixtureVulnerabilitiesApi = (
  records: FixtureRecords = {
    vulnerabilities: fixtureVulnerabilities(Date.now()),
    sweeps: fixtureSweeps(Date.now()),
  },
  options: FixtureOptions = {}
): FixtureApi => {
  let vulnerabilities = records.vulnerabilities;
  let listed = options.books ?? DEFAULT_BOOKS;
  const watchers = new Map<Watch<VulnerabilityFeedItem>, VulnerabilityCheckout | null>();
  const dismissed: DismissInput[] = [];
  const reopened: ReopenInput[] = [];
  const watched: Array<VulnerabilityCheckout | null> = [];

  const homes = new Map<string, VulnerabilityBookKey>(
    listed.homes.map(([n, key]) => [`V-${n}`, key])
  );

  const homeOf = (id: string) => homes.get(id) ?? WORKSPACE_KEY;

  const placement = (v: Vulnerability): VulnerabilityPlacement => ({
    vulnerabilityId: v.id,
    home: homeOf(v.id),
    alsoIn: [],
  });

  const loopSweeps = (constellationId: string, taskId: string) =>
    new Set(
      records.sweeps
        .filter(
          (s) => s.loopOrigin?.constellationId === constellationId && s.loopOrigin.taskId === taskId
        )
        .map((s) => s.id)
    );

  const inLoop = (v: Vulnerability, constellationId: string, taskId: string) => {
    const ids = loopSweeps(constellationId, taskId);

    return v.credits.some((c) => ids.has(c.sweepId));
  };

  const bookSummary = (b: ListedBook) => {
    const mine = vulnerabilities.filter((v) => bookId(homeOf(v.id)) === bookId(b.key));

    return new VulnerabilityBookSummary({ ...b, open: countOpen(mine), records: mine.length });
  };

  const loopSummary = (l: ListedLoop) => {
    const mine = vulnerabilities.filter((v) => inLoop(v, l.constellationId, l.taskId));

    return new LoopBookSummary({
      ...l,
      open: countOpen(mine),
      leadDismissed: mine.filter((v) => v.dismissal?.lead != null).length,
    });
  };

  const pageSize = options.pageSize ?? BOOKS_PAGE_MAX;
  const totals = () => ({ booksTotal: listed.books.length, loopsTotal: listed.loops.length });

  /** One page of the listing; the cursor is the index of its first entry. */
  const listing = (cursor: string | null = null) => {
    const from = cursor === null ? 0 : Number(cursor);
    const to = from + pageSize;
    const more = to < Math.max(listed.books.length, listed.loops.length);

    return new VulnerabilityBooks({
      books: listed.books.slice(from, to).map(bookSummary),
      loops: listed.loops.slice(from, to).map(loopSummary),
      ...totals(),
      next: more ? String(to) : null,
    });
  };

  /** A change's delta: the record's home book and the Loops it is in, with no `next`. */
  const delta = (v: Vulnerability) =>
    new VulnerabilityBooks({
      books: listed.books.filter((b) => bookId(b.key) === bookId(homeOf(v.id))).map(bookSummary),
      loops: listed.loops.filter((l) => inLoop(v, l.constellationId, l.taskId)).map(loopSummary),
      ...totals(),
    });

  const inBook = (key: VulnerabilityBookKey, checkout: VulnerabilityCheckout) =>
    Match.valueTags(checkout, {
      All: () => true,
      Workspace: () => VulnerabilityBookKey.guards.Workspace(key),
      Worktree: (w) =>
        VulnerabilityBookKey.guards.Worktree(key) &&
        key.worktreeId === w.worktreeId &&
        (w.generation === undefined || key.generation === w.generation),
      Loop: () => false,
    });

  const select = (checkout: VulnerabilityCheckout) =>
    Match.valueTags(checkout, {
      Loop: ({ constellationId, taskId }) => {
        const ids = loopSweeps(constellationId, taskId);

        return {
          vulnerabilities: vulnerabilities.filter((v) => inLoop(v, constellationId, taskId)),
          sweeps: records.sweeps.filter((s) => ids.has(s.id)),
        };
      },
      All: () => ({ vulnerabilities, sweeps: records.sweeps }),
      Workspace: (c) => ({
        vulnerabilities: vulnerabilities.filter((v) => inBook(homeOf(v.id), c)),
        sweeps: records.sweeps.filter((s) => inBook(bookKeyOfSweep(s), c)),
      }),
      Worktree: (c) => ({
        vulnerabilities: vulnerabilities.filter((v) => inBook(homeOf(v.id), c)),
        sweeps: records.sweeps.filter((s) => inBook(bookKeyOfSweep(s), c)),
      }),
    });

  const snapshot = (on: Watch<VulnerabilityFeedItem>, checkout: VulnerabilityCheckout | null) => {
    if (checkout === null) {
      on.next(
        VulnerabilityFeedItem.cases.Snapshot.make({
          list: new VulnerabilityList({ vulnerabilities, sweeps: records.sweeps }),
        })
      );

      return;
    }

    const failure = options.failing?.get(checkoutId(checkout));

    if (failure !== undefined) {
      on.end?.(failure);

      return;
    }

    const chosen = select(checkout);
    const parts = chunks(chosen.vulnerabilities, options.partSize ?? Number.POSITIVE_INFINITY);

    parts.forEach((part, index) => {
      const item = {
        list: new VulnerabilityList({
          vulnerabilities: part,
          sweeps: index === 0 ? chosen.sweeps : [],
          placements: part.map(placement),
        }),
        part: { index, remaining: parts.length - index - 1 },
      };

      // Part 0 carries the listing; later parts only add records.
      on.next(
        VulnerabilityFeedItem.cases.Snapshot.make(
          index === 0 ? { ...item, books: listing() } : item
        )
      );
    });
  };

  const change = (next: Vulnerability) => {
    vulnerabilities = vulnerabilities.map((v) => (v.id === next.id ? next : v));

    const changed = { vulnerabilities: [next], sweeps: [] };

    for (const [w, checkout] of watchers)
      w.next(
        VulnerabilityFeedItem.cases.Changed.make(
          checkout === null
            ? changed
            : { ...changed, placements: [placement(next)], books: delta(next) }
        )
      );

    return { ok: true as const, value: next };
  };

  /** A change sent to a book that isn't the record's home is refused, as the Daemon decides it. */
  const target = (id: VulnerabilityId, book: VulnerabilityBookKey | undefined) => {
    const v = vulnerabilities.find((r) => r.id === id);

    if (v === undefined) return refused("No such vulnerability");

    if (book !== undefined && bookId(book) !== bookId(homeOf(id)))
      return refused(`${id} isn’t in that book`);

    return { ok: true as const, value: v };
  };

  return {
    dismissed,
    reopened,
    watched,
    relist: (books) => {
      listed = books;

      for (const [w, checkout] of watchers) if (checkout !== null) snapshot(w, checkout);
    },
    watch: (_, checkout, on) => {
      watchers.set(on, checkout);
      watched.push(checkout);
      queueMicrotask(() => {
        if (watchers.has(on)) snapshot(on, checkout);
      });

      return () => void watchers.delete(on);
    },
    books: async (_, cursor) => ({ ok: true, value: listing(cursor) }),
    dismiss: async (_, input) => {
      dismissed.push(input);
      const found = target(input.vulnerabilityId, input.book);

      if (!found.ok) return found;

      return change(
        patchVulnerability(found.value, {
          status: "dismissed",
          proposedDismissal: null,
          dismissal: new Dismissal({
            reason: input.reason,
            note: input.note,
            by: Actor.cases.Client.make({}),
            at: new Date().toISOString(),
            imported: null,
          }),
        })
      );
    },
    reopen: async (_, input) => {
      reopened.push(input);
      const found = target(input.vulnerabilityId, input.book);

      if (!found.ok) return found;

      const last = found.value.lastLeadDismissal;
      const reopenedAt = new Date().toISOString();
      const open = { status: "open", dismissal: null, reopenedByUser: true } as const;

      return change(
        patchVulnerability(
          found.value,
          last === undefined
            ? open
            : {
                ...open,
                lastLeadDismissal: new LeadDismissalRecord({
                  dismissal: last.dismissal,
                  reason: last.reason,
                  note: last.note,
                  at: last.at,
                  reopenedAt,
                }),
              }
        )
      );
    },
  };
};
