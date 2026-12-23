import { expect, test } from "bun:test";
import { SessionId, Turn, TurnId } from "@polaris/protocol";
import { turnsCsv } from "./turns.ts";

const turn = (
  status: Turn["status"],
  endedAt: string | null,
  interrupt: Partial<Pick<Turn, "interruptRequestedAt" | "interruptUnconfirmedAt">> = {}
) =>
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
    ...interrupt,
  });

const cells = (csv: string) => csv.trim().split("\r\n")[1] ?? "";

test("an interrupted Turn with a recorded request has its time to stop", () => {
  const stopped = turn("interrupted", "2026-12-05T10:00:09.500Z", {
    interruptRequestedAt: "2026-12-05T10:00:07.000Z",
  });

  expect(cells(turnsCsv([{ harness: "codex", turn: stopped, failure: null }]))).toBe(
    "s1,codex,5,interrupted,2026-12-05T10:00:00.000Z,2026-12-05T10:00:09.500Z,9500,2026-12-05T10:00:07.000Z,,2026-12-05T10:00:09.500Z,2500,"
  );
});

test("a Stop the Harness never confirmed says when Polaris gave up waiting", () => {
  const stuck = turn("working", null, {
    interruptRequestedAt: "2026-12-05T10:00:07.000Z",
    interruptUnconfirmedAt: "2026-12-05T10:00:37.000Z",
  });

  expect(cells(turnsCsv([{ harness: "codex", turn: stuck, failure: null }]))).toBe(
    "s1,codex,5,working,2026-12-05T10:00:00.000Z,,,2026-12-05T10:00:07.000Z,2026-12-05T10:00:37.000Z,,,"
  );
});

test("a working Turn has no end, and a failure's quotes, commas and lines stay one cell", () => {
  const csv = turnsCsv([
    { harness: "claude", turn: turn("working", null), failure: 'exit 1, "bad"\nretrying' },
  ]);

  expect(cells(csv)).toBe(
    's1,claude,5,working,2026-12-05T10:00:00.000Z,,,,,,,"exit 1, ""bad"" retrying"'
  );
  expect(csv).not.toContain("never exported");
});

test("a failure that reads as a spreadsheet formula is kept as text", () => {
  const csv = turnsCsv([
    { harness: "claude", turn: turn("failed", null), failure: '=HYPERLINK("http://x")' },
  ]);

  expect(cells(csv).endsWith(`,"'=HYPERLINK(""http://x"")"`)).toBe(true);
});
