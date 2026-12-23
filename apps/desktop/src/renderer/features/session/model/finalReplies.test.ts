import { expect, test } from "bun:test";
import { finalReplies, type ReplyStep } from "./finalReplies.ts";

const reply = (id: string, length: number): ReplyStep => ({
  kind: "reply",
  id,
  text: "x".repeat(length),
});

const work: ReplyStep = { kind: "work" };

const housekeeping: ReplyStep = { kind: "housekeeping" };

const steer: ReplyStep = { kind: "steer" };

const report: ReplyStep = { kind: "report" };

const kept: ReadonlyArray<readonly [string, ReadonlyArray<ReplyStep>, ReadonlyArray<string>]> = [
  ["only the last of several replies", [reply("a", 90), work, reply("b", 900)], ["b"]],
  ["the last reply with work after it", [reply("a", 90), work], ["a"]],
  [
    "the answer a sign-off followed after housekeeping",
    [work, reply("answer", 200), housekeeping, housekeeping, reply("done", 5)],
    ["answer", "done"],
  ],
  [
    "the answer past a short message between it and the sign-off",
    [reply("answer", 200), reply("saving", 20), housekeeping, reply("done", 5)],
    ["answer", "done"],
  ],
  ["a long answer across one real call", [reply("a", 400), work, reply("done", 5)], ["a", "done"]],
  ["no shorter answer across a real call", [reply("a", 399), work, reply("done", 5)], ["done"]],
  ["no answer two real calls back", [reply("a", 900), work, work, reply("done", 5)], ["done"]],
  ["no narration close to the sign-off's length", [reply("a", 200), reply("b", 150)], ["b"]],
  ["no answer from before a steer", [reply("a", 100), steer, work, reply("done", 5)], ["done"]],
  [
    "a substantial reply just before a steer",
    [reply("a", 120), steer, work, work, reply("b", 500)],
    ["a", "b"],
  ],
  [
    "a substantial reply just before a report",
    [reply("a", 120), report, work, work, reply("b", 500)],
    ["a", "b"],
  ],
  ["nothing without a reply", [work, housekeeping], []],
];

test.each(kept)("keeps %s", (_, steps, ids) => {
  expect([...finalReplies(steps)].sort()).toEqual([...ids].sort());
});

test("a last reply with headings, code or a list is no sign-off, however short", () => {
  for (const text of ["## Result\nFine", "```\nok\n```", "- one\n- two"])
    expect([
      ...finalReplies([reply("a", 300), housekeeping, { kind: "reply", id: "b", text }]),
    ]).toEqual(["b"]);
});
