/** The picker's groups, a row's checkout, who a dismissal reads as, and a parted snapshot (ADR 0146). */
import {
  Actor,
  ConstellationId,
  Dismissal,
  ImportedDismissal,
  SweepId,
  VulnerabilityBookKey,
  VulnerabilityBookSummary,
  VulnerabilityFeedItem,
  VulnerabilityId,
  VulnerabilityList,
  TaskId,
  WorktreeId,
} from "@polaris/protocol";
import { expect, test } from "bun:test";
import { Struct } from "effect";
import { dismisserOf } from "./copy.ts";
import { booksFixture, SESSION_COOKIE_KEY, UPLOAD_KEY, WORKSPACE_KEY } from "../preview/books.ts";
import { fixtureVulnerabilitiesApi } from "../preview/fixtureApi.ts";
import {
  bookId,
  checkoutName,
  filterPicker,
  mergeListing,
  pickerGroups,
  selectionLabel,
  unlisted,
} from "./books.ts";
import { history } from "./history.ts";
import { EMPTY_BOOK, foldFeed } from "./feed.ts";

const NOW = 1_700_000_000_000;

const fixture = booksFixture(NOW);

const BOOK_FIELDS = [
  "key",
  "handle",
  "state",
  "path",
  "branch",
  "origin",
  "removedAt",
  "records",
  "sweeps",
  "lastSweepAt",
] as const;

const NONE_OPEN = { critical: 0, high: 0, medium: 0, low: 0 };

const listing = async () => {
  const answer = await fixtureVulnerabilitiesApi(fixture.records, { books: fixture.books }).books(
    { hostKey: "h", workspaceId: fixture.records.vulnerabilities[0]!.workspaceId },
    null
  );

  if (!answer.ok) throw new Error("no listing");

  return answer.value;
};

test("the picker lists all checkouts, the workspace directory, live worktrees, removed ones under their constellation, then loops", async () => {
  const groups = pickerGroups(await listing());

  expect(groups.map((g) => [g.heading, g.entries.map((e) => [e.id, e.open])])).toEqual([
    [
      "Checkouts",
      [
        ["all", 11],
        ["workspace", 7],
      ],
    ],
    ["Worktrees", [["worktree:wt-upload-disposition:1:marker-upload", 1]]],
    [
      "Removed · Harden sign-in",
      [
        ["worktree:wt-csrf-origin:1:marker-csrf-origin", 2],
        ["worktree:wt-session-cookie:1:marker-session-cookie", 1],
      ],
    ],
    ["Loops", [["loop:c-harden-sign-in:L1", 3]]],
  ]);
});

test("a row names its home book, and a removed worktree's book carries the removed marker", async () => {
  const books = await listing();

  const place = (home: VulnerabilityBookKey) => ({
    vulnerabilityId: VulnerabilityId.make("V-1"),
    home,
    alsoIn: [],
  });

  expect(checkoutName(place(WORKSPACE_KEY), books)).toEqual({
    name: "workspace directory",
    state: null,
  });
  expect(checkoutName(place(UPLOAD_KEY), books)).toEqual({
    name: "fix/upload-disposition",
    state: null,
  });
  expect(checkoutName(place(SESSION_COOKIE_KEY), books)).toEqual({
    name: "fix/session-cookie",
    state: "removed",
  });
  // A Daemon without books places nothing, so the row names no checkout.
  expect(checkoutName(undefined, books)).toBeNull();
});

test("the picker's button says the selection, and names a worktree by its branch", async () => {
  const books = await listing();
  const removed = pickerGroups(books)[2]!.entries[1]!;

  expect(selectionLabel(removed.checkout, books)).toBe("Worktree fix/session-cookie");
  expect(selectionLabel(pickerGroups(books)[3]!.entries[0]!.checkout, books)).toBe(
    "Loop Sign-in security loop"
  );
});

test("a dismissal reads as the lead's, an import's or the user's, the lead's stamp winning", () => {
  const lead = fixture.records.vulnerabilities.find((v) => v.id === "V-13")!.dismissal!;
  const base = { reason: "wont-fix", note: null, by: Actor.cases.Client.make({}), at: "" } as const;

  const imported = new ImportedDismissal({
    tool: "Semgrep",
    justification: null,
    sweepId: SweepId.make("S-1"),
  });

  expect(dismisserOf(lead)).toBe("by the lead");
  expect(dismisserOf(new Dismissal({ ...base, imported: null }))).toBe("by you");
  expect(dismisserOf(new Dismissal({ ...base, imported }))).toBe("by an import");
});

test("part 0 replaces what is held and brings the listing; later parts add; a change keeps both", async () => {
  const books = await listing();
  const [a, b, c] = fixture.records.vulnerabilities;
  const place = (v: typeof a) => ({ vulnerabilityId: v!.id, home: WORKSPACE_KEY, alsoIn: [] });

  const part = (vs: ReadonlyArray<typeof a>, index: number, remaining: number) => {
    const item = {
      list: new VulnerabilityList({
        vulnerabilities: vs.map((v) => v!),
        sweeps: [],
        placements: vs.map(place),
      }),
      part: { index, remaining },
    };

    return VulnerabilityFeedItem.cases.Snapshot.make(index === 0 ? { ...item, books } : item);
  };

  const stale = foldFeed(EMPTY_BOOK, part([c], 0, 0));
  const first = foldFeed(stale, part([a], 0, 1));

  expect(first.vulnerabilities.map((v) => v.id)).toEqual([a!.id]);
  expect(first.partsRemaining).toBe(1);

  const whole = foldFeed(first, part([b], 1, 0));

  expect(whole.vulnerabilities.map((v) => v.id)).toEqual([a!.id, b!.id]);
  expect([...whole.placements.keys()]).toEqual([a!.id, b!.id]);
  expect(whole.books).toBe(books);
  expect(whole.partsRemaining).toBe(0);

  const changed = foldFeed(
    whole,
    VulnerabilityFeedItem.cases.Changed.make({ vulnerabilities: [c!], sweeps: [] })
  );

  expect(changed.vulnerabilities).toHaveLength(3);
  expect(changed.books).toBe(books);
  expect(changed.placements.size).toBe(2);
});

test("the listing pages and its deltas merge by key, and what is still unlisted is counted", async () => {
  const api = fixtureVulnerabilitiesApi(fixture.records, { books: fixture.books, pageSize: 2 });
  const at = { hostKey: "h", workspaceId: fixture.records.vulnerabilities[0]!.workspaceId };
  const first = await api.books(at, null);

  if (!first.ok || first.value.next == null) throw new Error("no first page");
  expect(unlisted(first.value)).toBe(2);

  const second = await api.books(at, first.value.next);

  if (!second.ok) throw new Error("no second page");
  const whole = mergeListing(first.value, second.value);

  expect(unlisted(whole)).toBe(0);
  expect(pickerGroups(whole).flatMap((g) => g.entries.map((e) => e.id))).toHaveLength(6);

  const cookie = (l: typeof whole) =>
    l.books.find((b) => bookId(b.key) === bookId(SESSION_COOKIE_KEY))!.open;

  const held = whole.books.find((b) => bookId(b.key) === bookId(SESSION_COOKIE_KEY))!;

  const delta = {
    books: [new VulnerabilityBookSummary({ ...Struct.pick(held, BOOK_FIELDS), open: NONE_OPEN })],
    loops: [],
  };

  expect(cookie(whole)).not.toEqual(NONE_OPEN);
  // The delta replaces one book in place and keeps the totals it doesn't carry.
  const after = mergeListing(whole, delta);

  expect(cookie(after)).toEqual(NONE_OPEN);
  expect(after.books.map((b) => bookId(b.key))).toEqual(whole.books.map((b) => bookId(b.key)));
  expect(unlisted(after)).toBe(0);
});

test("a lead's dismissal the user reopened stays in the history: dismissed by the lead, then reopened by you", () => {
  const v = fixture.records.vulnerabilities.find((r) => r.id === "V-16")!;

  expect(
    history(v, fixture.records.sweeps)
      .filter((e) => e.kind === "dismissed" || e.kind === "reopened")
      .map((e) => [e.title, e.detail])
  ).toEqual([
    [
      "Dismissed as False positive by the lead",
      "claude · opus-5.5 · The refresh handler logs only the token's hash; checked against auth/refresh.ts:41.",
    ],
    ["Reopened by you", ""],
  ]);
});

const removedBook = (n: number, constellationId: string, constellation: string) =>
  new VulnerabilityBookSummary({
    key: VulnerabilityBookKey.cases.Worktree.make({
      worktreeId: WorktreeId.make(`wt-${n}`),
      generation: 1,
      identity: null,
    }),
    handle: "S-1",
    state: "removed",
    path: null,
    branch: `fix/branch-${n}`,
    origin: {
      constellationId: ConstellationId.make(constellationId),
      constellation,
      taskId: TaskId.make("F1"),
    },
    removedAt: null,
    open: { critical: 0, high: 1, medium: 0, low: 0 },
    records: 1,
    sweeps: 1,
    lastSweepAt: null,
  });

test("two constellations with one name keep separate removed groups, each keyed apart", () => {
  const groups = pickerGroups({
    books: [removedBook(1, "c-a", "Harden sign-in"), removedBook(2, "c-b", "Harden sign-in")],
    loops: [],
  });

  const removed = groups.filter((g) => g.heading === "Removed · Harden sign-in");

  expect(removed.map((g) => g.entries.length)).toEqual([1, 1]);
  expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
});

test("the picker filters by every word, renders at most its cap, and counts the matches it left out", () => {
  const books = Array.from({ length: 250 }, (_, n) => removedBook(n, "c-a", "Harden sign-in"));
  const groups = pickerGroups({ books, loops: [] });

  const capped = filterPicker(groups, "", 200);

  expect(capped.groups.flatMap((g) => g.entries)).toHaveLength(200);
  expect(capped.hidden).toBe(51);

  const narrowed = filterPicker(groups, "branch-24 harden", 200);

  expect(narrowed.groups.flatMap((g) => g.entries).map((e) => e.id)).toHaveLength(11);
  expect(narrowed.hidden).toBe(0);
  expect(filterPicker(groups, "nothing-like-this", 200).groups).toEqual([]);
});

test("the books fixture is synthetic: no home directory of a real user, and each record its own finding", () => {
  const paths = fixture.books.books.map((b) => b.path ?? "");

  expect(paths.filter((p) => p.startsWith("/Users/"))).toEqual([]);

  const own = fixture.records.vulnerabilities.filter((v) => /^V-1[2-6]$/.test(v.id));

  expect(new Set(own.map((v) => v.description)).size).toBe(own.length);
});
