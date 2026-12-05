import { expect, test } from "bun:test";
import { SessionId, Turn, TurnId } from "@polaris/protocol";
import { turnsCsv } from "./turns.ts";

const turn = (status: Turn["status"], endedAt: string | null) =>
  Turn.make({
    id: TurnId.make("t1"),
    sessionId: SessionId.make("s1"),
    index: 4,
    prompt: "never exported",
    attachments: [],
    model: null,
    effort: null,
    status,
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: "2026-12-05T10:00:00.000Z",
    endedAt,
  });

const cells = (csv: string) => csv.trim().split("\r\n")[1] ?? "";

test("an interrupted Turn with a recorded request has its time to stop", () => {
  // ENG-1131's `interruptRequestedAt`, as a Turn will carry it once that lands.
  const stopped = turn("interrupted", "2026-12-05T10:00:09.500Z");
  Object.assign(stopped, { interruptRequestedAt: "2026-12-05T10:00:07.000Z" });

  expect(cells(turnsCsv([{ harness: "codex", turn: stopped, failure: null }]))).toBe(
    "s1,codex,5,interrupted,2026-12-05T10:00:00.000Z,2026-12-05T10:00:09.500Z,9500,2026-12-05T10:00:07.000Z,2026-12-05T10:00:09.500Z,2500,"
  );
});

test("a working Turn has no end, and a failure's quotes, commas and lines stay one cell", () => {
  const csv = turnsCsv([
    { harness: "claude", turn: turn("working", null), failure: 'exit 1, "bad"\nretrying' },
  ]);

  expect(cells(csv)).toBe(
    's1,claude,5,working,2026-12-05T10:00:00.000Z,,,,,,"exit 1, ""bad"" retrying"'
  );
  expect(csv).not.toContain("never exported");
});

test("a failure that reads as a spreadsheet formula is kept as text", () => {
  const csv = turnsCsv([
    { harness: "claude", turn: turn("failed", null), failure: '=HYPERLINK("http://x")' },
  ]);

  expect(cells(csv).endsWith(`,"'=HYPERLINK(""http://x"")"`)).toBe(true);
});
