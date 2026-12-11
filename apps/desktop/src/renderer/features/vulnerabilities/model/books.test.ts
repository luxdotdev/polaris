/** The picker's groups, a row's checkout, who a dismissal reads as, and a parted snapshot (ADR 0146). */
import {
  Actor,
  Dismissal,
  ImportedDismissal,
  SweepId,
  VulnerabilityBookKey,
  VulnerabilityFeedItem,
  VulnerabilityId,
  VulnerabilityList,
} from "@polaris/protocol";
import { expect, test } from "bun:test";
import { dismisserOf } from "./copy.ts";
import { booksFixture, SESSION_COOKIE_KEY, UPLOAD_KEY, WORKSPACE_KEY } from "../preview/books.ts";
import { fixtureVulnerabilitiesApi } from "../preview/fixtureApi.ts";
import { checkoutName, pickerGroups, selectionLabel } from "./books.ts";
import { EMPTY_BOOK, foldFeed } from "./feed.ts";

const NOW = 1_700_000_000_000;

const fixture = booksFixture(NOW);

const listing = async () => {
  const answer = await fixtureVulnerabilitiesApi(fixture.records, { books: fixture.books }).books({
    hostKey: "h",
    workspaceId: fixture.records.vulnerabilities[0]!.workspaceId,
  });

  if (!answer.ok) throw new Error("no listing");

  return answer.value;
};

test("the picker lists all checkouts, the workspace directory, live worktrees, removed ones under their constellation, then loops", async () => {
  const groups = pickerGroups(await listing());

  expect(groups.map((g) => [g.heading, g.entries.map((e) => [e.id, e.open])])).toEqual([
    [
      "Checkouts",
      [
        ["all", 10],
        ["workspace", 7],
      ],
    ],
    ["Worktrees", [["worktree:wt-upload-disposition:1:marker-upload", 1]]],
    [
      "Removed · Harden sign-in",
      [
        ["worktree:wt-csrf-origin:1:marker-csrf-origin", 1],
        ["worktree:wt-session-cookie:1:marker-session-cookie", 1],
      ],
    ],
    ["Loops", [["loop:c-harden-sign-in:L1", 2]]],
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
