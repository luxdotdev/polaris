import { describe, expect, test } from "bun:test";
import {
  AsideAnswerer,
  AsideEvent,
  applyAsideDelta,
  asideBringInText,
  asideQuestionOf,
  foldAsideEvent,
  openAside,
  type Aside,
} from "./aside.ts";
import { AsideEntryId, AsideId, SessionId } from "./ids.ts";

const sessionId = SessionId.make("s1");

const answeredBy = AsideAnswerer.make({ harness: "claude", model: null });

const asked = (asideId: string, entryId: string, question: string, askedAt: string) =>
  AsideEvent.cases.AsideAsked.make({
    sessionId,
    asideId: AsideId.make(asideId),
    entryId: AsideEntryId.make(entryId),
    question,
    answeredBy,
    askedAt,
  });

const fold = (events: ReadonlyArray<AsideEvent>): ReadonlyArray<Aside> =>
  events.reduce<ReadonlyArray<Aside>>(foldAsideEvent, []);

describe("foldAsideEvent", () => {
  test("follow-ups join the open Aside; after Clear the next question opens a new one", () => {
    const asides = fold([
      asked("a1", "e1", "why?", "t1"),
      asked("a1", "e2", "and then?", "t2"),
      AsideEvent.cases.AsideCleared.make({
        sessionId,
        asideId: AsideId.make("a1"),
        clearedAt: "t3",
      }),
      asked("a2", "e3", "fresh", "t4"),
    ]);

    expect(
      asides.map((a) => [a.id, a.openedAt, a.clearedAt, a.entries.map((e) => e.question)])
    ).toEqual([
      ["a1", "t1", "t3", ["why?", "and then?"]],
      ["a2", "t4", null, ["fresh"]],
    ]);
    expect(openAside(asides)?.id).toBe(AsideId.make("a2"));
  });

  test("an ending settles only its own entry, with its answer, status and error", () => {
    const asideId = AsideId.make("a1");

    const asides = fold([
      asked("a1", "e1", "q1", "t1"),
      asked("a1", "e2", "q2", "t2"),
      asked("a1", "e3", "q3", "t3"),
      AsideEvent.cases.AsideAnswered.make({
        sessionId,
        asideId,
        entryId: AsideEntryId.make("e1"),
        answer: "all of it",
        endedAt: "t4",
      }),
      AsideEvent.cases.AsideFailed.make({
        sessionId,
        asideId,
        entryId: AsideEntryId.make("e2"),
        answer: "part",
        error: "timed out",
        endedAt: "t5",
      }),
    ]);

    expect(asides[0]?.entries.map((e) => [e.id, e.status, e.answer, e.error, e.endedAt])).toEqual([
      ["e1", "answered", "all of it", null, "t4"],
      ["e2", "failed", "part", "timed out", "t5"],
      ["e3", "answering", "", null, null],
    ]);
  });
});

test("bringing an entry in quotes its question and answer, trimmed", () => {
  expect(asideBringInText({ question: " why X? ", answer: "Because Y.\n" })).toBe(
    "From an aside:\n\nQ: why X?\n\nA: Because Y."
  );
});

test("a delta resent from offset 0 replaces the text, and one past the end is dropped", () => {
  const held = applyAsideDelta("Because", 7, " the");

  expect(held).toBe("Because the");
  expect(applyAsideDelta(held, 0, "Because the ")).toBe("Because the ");
  expect(applyAsideDelta(held, 20, "late")).toBe("Because the");
});

test.each([
  ["/btw why did it fail?", "why did it fail?"],
  ["  \n/BTW  why? ", "why?"],
  ["/Btw\nwhy\nnow?", "why\nnow?"],
  ["/btw", ""],
  ["/btw   ", ""],
  ["/btwx why?", null],
  ["see /btw for that", null],
  ["btw, fix it", null],
  ["/bt", null],
])("asideQuestionOf(%j) is %j", (text, question) => {
  expect(asideQuestionOf(text)).toBe(question);
});
