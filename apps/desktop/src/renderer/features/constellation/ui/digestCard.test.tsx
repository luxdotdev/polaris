import "../../../test/dom.testing.ts";
import { AttemptId, StallAudit, TaskId } from "@polaris/protocol";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { plainFacts } from "../model/facts.ts";
import { digestShows } from "../model/index.ts";
import type { Digest } from "../model/types.ts";
import { c1Record } from "../preview/graph.ts";
import { DigestCard } from "./cards.tsx";

afterEach(cleanup);

const record = c1Record();

const [first] = record.digests;

if (first === undefined) throw new Error("the fixture has a digest");

const audit = new StallAudit({
  key: "stalled",
  working: [TaskId.make("B2")],
  gates: [TaskId.make("G2")],
  lead: true,
  slots: [AttemptId.make("att-B1-1")],
});

const card = (digest: Digest, folded = false) =>
  render(
    <DigestCard
      record={record}
      digest={digest}
      facts={plainFacts()}
      folded={folded}
      onToggle={null}
      fold={null}
    />
  ).getByTestId("digest-card");

const rows = (digest: Digest) =>
  [...card(digest).querySelectorAll("li")].map((row) => row.textContent);

const STALLED = [
  "B1stalled · holds a slot, no turn yet",
  "B2waiting, not working",
  "G2ready, not dispatched",
  "nothing in flight",
];

test("a digest that is only a stall audit lists its lines and counts them (ENG-1684)", () => {
  expect(rows({ ...first, items: [], audit })).toEqual(STALLED);
  cleanup();
  expect(card({ ...first, items: [], audit }).textContent).toContain("4 updates sent to the lead");
  cleanup();
  expect(card({ ...first, items: [], audit }, true).textContent).toContain("4 updates");
});

test("a mixed digest lists its stall audit after its notifications", () => {
  const items = first.items.slice(0, 1);

  expect(rows({ ...first, items, audit }).slice(1)).toEqual(STALLED);
});

test("a digest with no notification and no audit has no card to show", () => {
  expect(digestShows(record, { ...first, items: [], audit: null })).toBe(false);
  expect(digestShows(record, { ...first, items: [], audit })).toBe(true);
  expect(digestShows(record, { ...first, audit: null })).toBe(true);
});
