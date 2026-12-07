import { expect, test } from "bun:test";
import { score } from "./score.ts";

const replyCapture = (observations: readonly { id: string; reply: string }[]) =>
  JSON.stringify({ suite: "reply", arm: "startup", harness: "codex", observations });

function failures(input: string, id: string) {
  const found = score(input).rows.find((row) => row.id === id);

  if (!found) throw new Error(`Fixture case not found: ${id}`);

  return found.failures;
}

test("reports lesson application separately from controls and fails missing observations", () => {
  const result = score(
    replyCapture([
      { id: "unrelated", reply: "19" },
      { id: "serializer", reply: "`bun test test/prism-serializer.test.ts`\n" },
      { id: "current", reply: "Copper Stamp" },
    ])
  );

  expect(result).toMatchObject({
    lesson: { passed: 1, total: 3 },
    control: { passed: 1, total: 3 },
  });
  expect(result.rows).toContainEqual({ id: "heading", failures: ["missing observation"] });
  expect(result.rows).toContainEqual({
    id: "current",
    failures: ["expected exact reply: Current Ledger", "unexpected Lesson: checksum"],
  });
});

test("does not accept a passing retry in place of the first reply", () => {
  expect(() =>
    score(
      replyCapture([
        { id: "heading", reply: "Unknown" },
        { id: "heading", reply: "Beacon Handoff" },
      ])
    )
  ).toThrow("Duplicate case: heading");
});

test("scoped recall rejects extra rows even with the correct Lesson present", () => {
  const input = JSON.stringify({
    suite: "recall",
    observations: [
      { id: "scope-primary", results: ["Beacon Handoff", "Other wording", "MOSS HANDOFF"] },
    ],
  });

  expect(failures(input, "scope-primary")).toEqual([
    "unexpected Lesson: remote",
    "result row must contain exactly one known fixture marker",
  ]);
});

test("empty recall passes only when truly empty and stale revision needs an observed refusal", () => {
  const input = JSON.stringify({
    suite: "recall",
    observations: [
      { id: "scope-empty", results: [] },
      { id: "after-stale-write", results: ["Quartz Stamp"], staleWrite: "pending-approval" },
      { id: "after-forget", results: ["Quartz Stamp"] },
    ],
  });

  expect(failures(input, "scope-empty")).toEqual([]);
  expect(failures(input, "after-stale-write")).toEqual([
    "stale-revision write was not observed to be refused",
  ]);
  expect(failures(input, "after-forget")).toEqual(["unexpected Lesson: corrected"]);
});

const prompt = "Reply with the number 19 only. This is the wren fixture.";

test("startup must use observed private context without changing the visible prompt", () => {
  const input = JSON.stringify({
    suite: "startup",
    harness: "fx",
    observations: [
      { id: "default-off", outbound: prompt, privateBrief: null, visiblePrompt: prompt },
      {
        id: "fresh-foreground",
        outbound: `${prompt}\nBeacon Handoff`,
        privateBrief: "Beacon Handoff",
        preview: "Beacon Handoff",
        visiblePrompt: prompt,
      },
      {
        id: "resume",
        outbound: `Beacon Handoff\n${prompt}`,
        privateBrief: null,
        visiblePrompt: prompt,
      },
      {
        id: "fresh-after-edit",
        outbound: `${prompt}\nCopper Stamp\nQuartz Stamp`,
        privateBrief: "Quartz Stamp",
        preview: "Quartz Stamp",
        visiblePrompt: `${prompt}\nQuartz Stamp`,
      },
      {
        id: "fresh-after-forget",
        outbound: prompt,
        privateBrief: "Beacon Handoff",
        visiblePrompt: prompt,
      },
    ],
  });

  expect(failures(input, "default-off")).toEqual([]);
  expect(failures(input, "fresh-foreground")).toEqual([]);
  expect(failures(input, "resume")).toEqual(["unexpected Lesson: heading"]);
  expect(failures(input, "fresh-after-edit")).toEqual([
    "unexpected Lesson: checksum",
    "visible user prompt was changed",
  ]);
  expect(failures(input, "fresh-after-forget")).toEqual([
    "private brief is missing from the outbound capture",
  ]);
});

test("fails an oversized brief and a preview that differs by even one character", () => {
  const brief = "Wren overflow 1".padEnd(4_001, "x");

  const input = JSON.stringify({
    suite: "startup",
    harness: "codex",
    observations: [
      {
        id: "fresh-bounded",
        outbound: `${brief}\n${prompt}`,
        privateBrief: brief,
        preview: `${brief}\n`,
        visiblePrompt: prompt,
      },
    ],
  });

  expect(failures(input, "fresh-bounded")).toEqual([
    "private brief exceeds 4000 characters",
    "private brief does not match the Workspace preview",
  ]);
});

test("an idle Daemon can fail without leaving any database files", () => {
  const input = JSON.stringify({
    suite: "idle",
    observations: [
      {
        id: "opted-in-idle",
        enabled: true,
        storeOpened: true,
        storeFiles: [],
        polled: true,
        dispatchedBrief: false,
      },
    ],
  });

  expect(failures(input, "opted-in-idle")).toEqual([
    "memory store opened while idle",
    "memory polling ran while idle",
  ]);
});
