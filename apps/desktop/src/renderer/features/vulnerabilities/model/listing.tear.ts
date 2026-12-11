/**
 * Tear model for the picker's listing (ADR 0143, ADR 0146): a paged read, a watch's part 0 and
 * its deltas, books appearing and Loops canceled, the Host dropping mid-read and reconnecting,
 * and the selected book's watch failing so only the read keeps the listing.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import {
  LoopBookSummary,
  RoundNumber,
  TaskId,
  ConstellationId,
  VulnerabilityBookKey,
  VulnerabilityBooks,
  VulnerabilityBookSummary,
  WorkspaceId,
  WorktreeId,
} from "@polaris/protocol";
import { Data } from "effect";
import type { Result } from "../../../../shared/api.ts";
import { type BookListing, entryKeyOf } from "./books.ts";
import type { VulnerabilitiesAt } from "./feed.ts";
import { createListingPager, type ListingPager, listingRunKey } from "./listing.ts";

const AT: VulnerabilitiesAt = { hostKey: "local", workspaceId: WorkspaceId.make("w-parcelbox") };

/** Book or Loop names; `l*` are Loops. Page size 2 splits them over several pages. */
const ENTRIES = ["b0", "b1", "b2", "b3", "l0", "l1"] as const;

type Entry = (typeof ENTRIES)[number];

const PAGE = 2;

const isLoop = (e: Entry) => e.startsWith("l");

const counts = (open: number) => ({ critical: 0, high: open, medium: 0, low: 0 });

const loopOf = (e: Entry, open: number) =>
  new LoopBookSummary({
    constellationId: ConstellationId.make("c-harden"),
    constellation: "Harden sign-in",
    taskId: TaskId.make(e.toUpperCase()),
    title: `Loop ${e}`,
    round: RoundNumber.make(1),
    open: counts(open),
    leadDismissed: 0,
  });

const bookOf = (e: Entry, open: number) =>
  new VulnerabilityBookSummary({
    key: VulnerabilityBookKey.cases.Worktree.make({
      worktreeId: WorktreeId.make(`wt-${e}`),
      generation: 1,
      identity: null,
    }),
    handle: "S-1",
    state: "live",
    path: null,
    branch: `fix/${e}`,
    origin: null,
    removedAt: null,
    open: counts(open),
    records: open,
    sweeps: 1,
    lastSweepAt: null,
  });

const summaryOf = (e: Entry, open: number) => (isLoop(e) ? loopOf(e, open) : bookOf(e, open));

/** The Daemon's listing: which entries exist, in order, and each one's open count. */
type Daemon = ReadonlyMap<Entry, number>;

const pageOf = (daemon: Daemon, cursor: string | null): VulnerabilityBooks => {
  const from = cursor === null ? 0 : Number(cursor);
  const entries = [...daemon.entries()];
  const books = entries.filter(([e]) => !isLoop(e));
  const loops = entries.filter(([e]) => isLoop(e));
  const to = from + PAGE;

  return new VulnerabilityBooks({
    books: books.slice(from, to).map(([e, n]) => bookOf(e, n)),
    loops: loops.slice(from, to).map(([e, n]) => loopOf(e, n)),
    booksTotal: books.length,
    loopsTotal: loops.length,
    next: to < Math.max(books.length, loops.length) ? String(to) : null,
  });
};

const deltaOf = (daemon: Daemon, e: Entry): VulnerabilityBooks =>
  new VulnerabilityBooks({
    books: isLoop(e) ? [] : [bookOf(e, daemon.get(e) ?? 0)],
    loops: isLoop(e) ? [loopOf(e, daemon.get(e) ?? 0)] : [],
  });

interface Fetch {
  readonly id: number;
  readonly epoch: number;
  /** What the Daemon answers, as it stood when asked. */
  readonly page: VulnerabilityBooks;
  readonly resolve: (r: Result<VulnerabilityBooks>) => void;
}

interface App {
  readonly pager: ListingPager;
  held: BookListing | null;
  daemon: Map<Entry, number>;
  connected: boolean;
  epoch: number;
  /** False once the selected book's watch failed: no part 0 or delta comes until it reopens. */
  watching: boolean;
  /** The Daemon changed on a connected Host whose watch had failed: nothing could tell the Client. */
  unseen: boolean;
  runKey: string | null;
  fetches: Fetch[];
  nextFetch: number;
}

type Act = Data.TaggedEnum<{
  count: { readonly entry: Entry; readonly open: number };
  toggle: { readonly entry: Entry };
  away: Record<never, never>;
  reconnect: Record<never, never>;
  watchFails: Record<never, never>;
  watchReopens: Record<never, never>;
  answer: { readonly index: number };
}>;

const Act = Data.taggedEnum<Act>();

interface Snap {
  readonly connected: boolean;
  readonly pending: number;
  readonly unseen: boolean;
  readonly held: ReadonlyArray<string>;
  readonly expected: ReadonlyArray<string>;
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const fetcher = (app: App) => (_: VulnerabilitiesAt, cursor: string | null) =>
  new Promise<Result<VulnerabilityBooks>>((resolve) => {
    app.fetches.push({
      id: ++app.nextFetch,
      epoch: app.epoch,
      page: pageOf(app.daemon, cursor),
      resolve,
    });
  });

/** What the hook's effect does: read again whenever its run key changes to a non-null one. */
const syncRun = (app: App) => {
  const key = listingRunKey({
    supported: true,
    connected: app.connected,
    epoch: app.epoch,
    retry: 0,
  });

  if (key !== app.runKey && key !== null) {
    app.unseen = false;
    void app.pager.refresh(fetcher(app), AT);
  }

  app.runKey = key;
};

/** A watch opening or the Daemon's books changing: a new snapshot's part 0. */
const part0 = (app: App) => {
  if (!app.connected || !app.watching) return;
  app.unseen = false;
  void app.pager.reset(fetcher(app), AT, pageOf(app.daemon, null));
};

/** A change no watch reports; one made while away must be caught up by the next connection. */
const unreported = (app: App) => {
  if (app.connected && !app.watching) app.unseen = true;
};

const count = (app: App, entry: Entry, open: number) => {
  if (!app.daemon.has(entry)) return;
  app.daemon.set(entry, open);

  if (app.connected && app.watching) app.pager.delta(AT, deltaOf(app.daemon, entry));
  else unreported(app);
};

const toggle = (app: App, entry: Entry) => {
  if (app.daemon.has(entry)) app.daemon.delete(entry);
  else app.daemon.set(entry, 1);
  unreported(app);
  part0(app);
};

const reconnect = (app: App) => {
  if (app.connected) return;
  app.connected = true;
  app.epoch += 1;
  // Every connection reads the listing again, whether or not the watch can reopen.
  app.unseen = false;
  syncRun(app);
  part0(app);
};

const answer = (app: App, index: number) => {
  const [call] = app.fetches.splice(index, 1);

  // A read the Host dropped never answers with a page.
  call?.resolve(
    app.connected && call.epoch === app.epoch
      ? { ok: true, value: call.page }
      : { ok: false, error: { code: "Disconnected", message: "Connection closed" } }
  );
};

const ACTS = (app: App) => ({
  count: (a: { readonly entry: Entry; readonly open: number }) => count(app, a.entry, a.open),
  toggle: (a: { readonly entry: Entry }) => toggle(app, a.entry),
  away: () => {
    app.connected = false;
    syncRun(app);
  },
  reconnect: () => reconnect(app),
  watchFails: () => {
    app.watching = false;
  },
  watchReopens: () => {
    if (app.watching) return;
    app.watching = true;
    part0(app);
  },
  answer: (a: { readonly index: number }) => answer(app, a.index),
});

const lines = (listing: BookListing | null) =>
  listing === null
    ? []
    : [...listing.books, ...listing.loops].map((e) => `${entryKeyOf(e)}=${e.open.high}`).toSorted();

const expectedLines = (daemon: Daemon) =>
  [...daemon.entries()].map(([e, n]) => `${entryKeyOf(summaryOf(e, n))}=${n}`).toSorted();

const listingHost = host<App, Act, null, Snap>({
  open: () => {
    const app: App = {
      pager: createListingPager({
        get: () => app.held,
        set: (_, listing) => {
          app.held = listing;
        },
      }),
      held: null,
      daemon: new Map<Entry, number>([
        ["b0", 1],
        ["b1", 1],
        ["b2", 1],
        ["l0", 1],
      ]),
      connected: true,
      epoch: 0,
      watching: true,
      unseen: false,
      runKey: null,
      fetches: [],
      nextFetch: 0,
    };

    syncRun(app);
    part0(app);

    return app;
  },
  async act(app, a) {
    Act.$match(a, ACTS(app));
    await settle();

    return null;
  },
  observe: (app) => ({
    connected: app.connected,
    pending: app.fetches.length,
    unseen: app.unseen,
    held: lines(app.held),
    expected: expectedLines(app.daemon),
  }),
  async close(app) {
    for (const call of app.fetches.splice(0))
      call.resolve({ ok: false, error: { code: "Closed", message: "closed" } });
    await settle();
  },
});

export default test<Act, Record<never, never>, { listing: typeof listingHost }>({
  id: "vulnerabilities-book-listing",
  maxSteps: 24,
  concurrency: 2,
  hosts: { listing: listingHost },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.listing;

    const out: Choice<Act>[] = [
      choice<Act>(Act.away(), 1),
      choice<Act>(Act.reconnect(), 2),
      choice<Act>(Act.watchFails(), 1),
      choice<Act>(Act.watchReopens(), 1),
      ...ENTRIES.flatMap((entry) => [
        choice<Act>(Act.toggle({ entry }), 1),
        choice<Act>(Act.count({ entry, open: 0 }), 1),
        choice<Act>(Act.count({ entry, open: 3 }), 1),
      ]),
    ];

    for (let index = 0; index < snap.pending; index++)
      out.push(choice<Act>(Act.answer({ index }), 6));

    return out;
  },
  act(w, a) {
    w.hosts.listing.send(a);
  },
  check(w) {
    const snap = w.snapshots.listing;

    // Once every read has answered on a connected Host, the picker holds exactly the Daemon's
    // books and Loops: none canceled or removed, none missing past page 1, no stale count.
    if (snap.connected && snap.pending === 0 && !snap.unseen)
      expect(snap.held, "listing-matches-daemon").toEqual(snap.expected);
  },
});
