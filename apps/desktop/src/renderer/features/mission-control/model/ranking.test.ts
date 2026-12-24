import { describe, expect, test } from "bun:test";
import { HOUR, ids, iso, lead, place, reviewFile, session } from "./fixtures.testing.ts";
import { matchSpans, rankQuery, REVIEW_CAP, wordScore } from "./ranking.ts";

describe("rankQuery", () => {
  test("a prefix beats a word start, which beats scattered letters; short words must appear as written", () => {
    expect(wordScore("po", "polaris") ?? 0).toBeGreaterThan(
      wordScore("po", "migrate to postgres") ?? 0
    );
    expect(wordScore("po", "migrate to postgres") ?? 0).toBeGreaterThan(
      wordScore("pol", "people only") ?? 0
    );
    expect(wordScore("pa", "people only")).toBeNull();
  });

  test("Needs You first, then each kind as a block led by its best match", () => {
    const items = [
      session("notes on deploy"),
      place("settings:deploy", "Deploy keys", ["settings"]),
      session("fix deploy script", { needsYou: "approval" }),
      place("view:review", "Review", ["deploy"]),
    ];

    expect(ids(rankQuery(items, "deploy"))).toEqual([
      "session:fix deploy script",
      "place:settings:deploy",
      "place:view:review",
      "session:notes on deploy",
    ]);
  });

  test("every word must match, in the title or an alias", () => {
    const items = [
      place("settings:hosts", "Hosts", ["settings", "ssh"]),
      place("settings:keys", "Keys", ["settings"]),
    ];

    expect(ids(rankQuery(items, "set ssh"))).toEqual(["place:settings:hosts"]);
  });

  test("ties go to the session updated most recently; Leads rank with sessions", () => {
    const items = [
      session("alphabet"),
      session("alpha", { updatedAt: iso(3 * HOUR) }),
      session("alpha", { id: "session:alpha-2", updatedAt: iso(HOUR) }),
      lead("alpha"),
    ];

    expect(ids(rankQuery(items, "alpha"))).toEqual([
      "session:alpha-2",
      "session:alpha",
      "lead:alpha",
      "session:alphabet",
    ]);
  });

  test("a Review of many matching files shows its best few and buries no other row (ENG-1365)", () => {
    const files = Array.from({ length: 40 }, (_, n) => reviewFile(`src/retry${n}/deep.ts`));
    const items = [...files, reviewFile("src/retry.ts"), session("the last retry")];
    const results = ids(rankQuery(items, "retry"));

    expect(results).toHaveLength(REVIEW_CAP + 1);
    expect(results[0]).toBe("review:file:src/retry.ts");
    expect(results).toContain("session:the last retry");
  });

  test("no match is a dead end: new session or search history, with the query", () => {
    const results = rankQuery([place("settings")], "  quasar  ");

    expect(results.map((r) => [r.kind, r.title])).toEqual([
      ["dead-end", "New session: quasar"],
      ["dead-end", "Search history for quasar"],
    ]);
  });

  test("Constellation workers never rank as their own rows", () => {
    const items = [session("deploy lead"), session("deploy worker")];

    expect(ids(rankQuery(items, "deploy", new Set(["deploy worker"])))).toEqual([
      "session:deploy lead",
    ]);
  });

  test("a blank query ranks nothing", () => {
    expect(rankQuery([place("settings")], "   ")).toEqual([]);
  });
});

test("matchSpans merges overlapping words into sorted spans", () => {
  expect(matchSpans("plan pol", "Polaris planning")).toEqual([
    [0, 3],
    [8, 12],
  ]);
  expect(matchSpans("pola olar", "Polaris")).toEqual([[0, 5]]);
});
