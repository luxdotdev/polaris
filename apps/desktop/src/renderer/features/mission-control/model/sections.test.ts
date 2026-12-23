import { describe, expect, test } from "bun:test";
import { HOUR, NOW, ids, iso, lead, place, session } from "./fixtures.testing.ts";
import { buildSections, stableMerge, stableMergeSections } from "./sections.ts";
import type { MissionItem, Section, SessionItem } from "./types.ts";

const build = (
  items: ReadonlyArray<MissionItem>,
  extra: {
    recent?: ReadonlyArray<string>;
    frecency?: Map<string, number>;
    workers?: Set<string>;
  } = {}
) =>
  buildSections({
    items,
    recent: extra.recent ?? [],
    frecency: extra.frecency ?? new Map<string, number>(),
    now: NOW,
    workers: extra.workers ?? new Set(),
  });

const sectionIds = (sections: ReadonlyArray<Section>) => sections.map((s) => s.id);

describe("buildSections", () => {
  test("fixed order whatever the input order, and empty sections left out", () => {
    const items = [
      session("busy", { state: "working" }),
      place("settings"),
      session("done", { unseenSince: iso(HOUR) }),
      session("asks", { needsYou: "approval" }),
    ];

    expect(sectionIds(build(items, { recent: ["place:settings"] }))).toEqual([
      "needsYou",
      "finished",
      "recent",
      "working",
    ]);
    expect(build([place("settings")])).toEqual([]);
  });

  test("Finished drops an Unseen session 12 hours after its Turn ended", () => {
    const sections = build([
      session("fresh", { unseenSince: iso(11 * HOUR) }),
      session("stale", { unseenSince: iso(12 * HOUR) }),
      session("seen", { unseenSince: null }),
    ]);

    expect(sections).toEqual([
      { id: "finished", items: [expect.objectContaining({ id: "session:fresh" })], overflow: 0 },
    ]);
  });

  test("each section is capped and counts the rest as overflow", () => {
    const working = Array.from({ length: 8 }, (_, n) =>
      session(`w${n}`, { state: "working", updatedAt: iso(n * HOUR) })
    );

    const [section] = build(working.toReversed());

    expect(section?.items.length).toBe(5);
    expect(section?.overflow).toBe(3);
    expect(ids(section?.items ?? [])).toEqual([
      "session:w0",
      "session:w1",
      "session:w2",
      "session:w3",
      "session:w4",
    ]);
  });

  test("workers never get rows and are not counted in Working", () => {
    const sections = build(
      [session("lead-run", { state: "working" }), session("worker", { state: "working" })],
      { workers: new Set(["worker"]), recent: ["session:worker"] }
    );

    expect(sections).toEqual([
      { id: "working", items: [expect.objectContaining({ id: "session:lead-run" })], overflow: 0 },
    ]);
  });

  test("a Lead with asking workers needs you; a row shows only in its first section", () => {
    const asks = session("asks", {
      needsYou: "question",
      state: "working",
      unseenSince: iso(HOUR),
    });

    const sections = build([lead("big", 2), lead("calm"), asks], {
      recent: ["session:asks", "lead:calm"],
      frecency: new Map([["session:asks", 3]]),
    });

    expect(sections.map((s) => [s.id, ids(s.items)])).toEqual([
      ["needsYou", ["lead:big", "session:asks"]],
      ["recent", ["lead:calm"]],
    ]);
  });

  test("Recent follows the visit order and skips ids that are gone; Frequent ranks by score", () => {
    const sections = build([place("a"), place("b"), place("c"), place("d")], {
      recent: ["place:b", "place:gone", "place:a"],
      frecency: new Map([
        ["place:c", 1],
        ["place:d", 4],
        ["place:a", 9],
      ]),
    });

    expect(sections.map((s) => [s.id, ids(s.items)])).toEqual([
      ["recent", ["place:b", "place:a"]],
      ["frequent", ["place:d", "place:c"]],
    ]);
  });

  test("rows clipped from Recent still show in Frequent and Working", () => {
    const opened = ["a", "b", "c", "d", "e", "f"].map((n) => place(n));
    const busy = session("busy", { state: "working" });

    const sections = build([...opened, busy], {
      recent: [...ids(opened), busy.id],
      frecency: new Map([["place:f", 2]]),
    });

    expect(sections.map((s) => [s.id, ids(s.items), s.overflow])).toEqual([
      ["recent", ["place:a", "place:b", "place:c", "place:d", "place:e"], 2],
      ["frequent", ["place:f"], 0],
      ["working", ["session:busy"], 0],
    ]);
  });
});

describe("stableMerge", () => {
  const rows = (...names: Array<string>) => names.map((n) => place(n));

  test("rows still present keep their place; departed slots take the newcomers", () => {
    const merged = stableMerge(rows("a", "b", "c", "d"), rows("e", "d", "a", "c"), null);

    expect(ids(merged)).toEqual(["place:a", "place:e", "place:c", "place:d"]);
  });

  test("newcomers past the departed slots append; slots with nothing to fill close", () => {
    expect(ids(stableMerge(rows("a", "b"), rows("b", "x", "y"), null))).toEqual([
      "place:x",
      "place:b",
      "place:y",
    ]);
    expect(ids(stableMerge(rows("a", "b", "c"), rows("c"), null))).toEqual(["place:c"]);
  });

  test("the focused row stays even when the new results drop it", () => {
    expect(ids(stableMerge(rows("a", "b", "c"), rows("c", "z"), "place:b"))).toEqual([
      "place:z",
      "place:b",
      "place:c",
    ]);
  });

  test("a present row carries the fresh copy", () => {
    const merged = stableMerge([session("s")], [session("s", { state: "working" })], null);

    expect(merged[0]?.kind === "session" ? merged[0].state : null).toBe("working");
  });
});

describe("stableMergeSections", () => {
  test("a focused row whose session moved section stays where it was, once", () => {
    const before = build([
      session("s", { needsYou: "approval" }),
      session("t", { needsYou: "approval" }),
    ]);

    const after = build([
      session("s", { state: "working" }),
      session("t", { needsYou: "approval" }),
    ]);

    const merged = stableMergeSections(before, after, "session:s");

    expect(merged.map((s) => [s.id, ids(s.items)])).toEqual([
      ["needsYou", ["session:s", "session:t"]],
    ]);
  });

  test("without focus on it, the moved row shows in its new section", () => {
    const before = build([
      session("s", { needsYou: "approval" }),
      session("t", { needsYou: "approval" }),
    ]);

    const after = build([
      session("s", { state: "working" }),
      session("t", { needsYou: "approval" }),
    ]);

    const merged = stableMergeSections(before, after, "session:t");

    expect(merged.map((s) => [s.id, ids(s.items)])).toEqual([
      ["needsYou", ["session:t"]],
      ["working", ["session:s"]],
    ]);
  });

  test("a kept focused row that moved section carries the new copy", () => {
    const before = build([
      session("s", { needsYou: "approval" }),
      session("t", { needsYou: "approval" }),
    ]);

    const after = build([
      session("s", { state: "working" }),
      session("t", { needsYou: "approval" }),
    ]);

    const [needsYou] = stableMergeSections(before, after, "session:s");
    const kept = needsYou?.items[0];

    expect(kept?.id).toBe("session:s");
    expect(kept?.kind === "session" ? [kept.state, kept.needsYou] : null).toEqual([
      "working",
      null,
    ]);
  });

  test("a newcomer cut by the cap is counted in overflow", () => {
    const asking = (n: number, patch: Partial<SessionItem> = {}) =>
      session(`n${n}`, { needsYou: "approval", updatedAt: iso(n * HOUR), ...patch });

    const before = build([6, 5, 4, 3, 2, 1].map((n) => asking(n)));

    const after = build([
      ...[1, 2, 3, 4, 5, 7].map((n) => asking(n)),
      asking(6, { needsYou: null, state: "working" }),
    ]);

    const [needsYou] = stableMergeSections(before, after, "session:n6");

    expect([ids(needsYou?.items ?? []), needsYou?.overflow]).toEqual([
      ["session:n1", "session:n2", "session:n3", "session:n4", "session:n5", "session:n6"],
      1,
    ]);
  });
});
