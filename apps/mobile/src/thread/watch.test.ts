import { describe, expect, test } from "bun:test";
import { ConstellationId, TurnItem, TurnTrigger } from "@polaris/protocol";
import { snapshot, turn } from "./daemon.testing.ts";
import { applySessionItem } from "./fold.ts";
import { threadRows, type ThreadRow } from "./rows.ts";

const watch = TurnTrigger.cases.WatchTurn.make({
  constellationId: ConstellationId.make("c1"),
  leadTurnIds: [],
  sinceRevision: 0,
});

const reply = (id: string, text: string) => TurnItem.cases.AssistantMessage.make({ id, text });

const messageUser = (id: string, kind: "update" | "decision", text: string) =>
  TurnItem.cases.ToolCall.make({
    id,
    name: "mcp__polaris__message_user",
    input: { kind, text },
    output: null,
    status: "completed",
  });

const status = TurnItem.cases.ToolCall.make({
  id: "s",
  name: "mcp__polaris__status",
  input: {},
  output: null,
  status: "completed",
});

const line = (row: ThreadRow): string =>
  row.kind === "watch"
    ? `watch: ${row.summary}${row.open ? " (open)" : ""}`
    : `${row.kind}: ${"text" in row ? row.text : ""}`;

/** The user's Turn, two Watch Turns (one says something), then the user again. */
const turns = (lastWatch: "working" | "completed" = "completed") =>
  applySessionItem(
    null,
    snapshot([
      { turn: turn(0, { prompt: "Run the overhaul" }), items: [reply("a", "Started.")] },
      {
        turn: turn(1, { prompt: "Lead turn t1 ended…", trigger: watch }),
        items: [status, reply("b", "Nothing for the user.")],
      },
      {
        turn: turn(2, {
          prompt: "Lead turn t2 ended…",
          trigger: watch,
          status: lastWatch,
          endedAt: lastWatch === "working" ? null : "2026-10-29T00:00:12.000Z",
        }),
        items: [reply("c", "Thinking aloud"), messageUser("m", "update", "B2 merged.")],
      },
      ...(lastWatch === "working"
        ? []
        : [{ turn: turn(3, { prompt: "Thanks" }), items: [reply("d", "Sure.")] }]),
    ])
  )?.turns ?? [];

test("a user-started Navigator Turn shows the prompt and explicit update, not plain prose", () => {
  const turns =
    applySessionItem(
      null,
      snapshot([
        {
          turn: turn(0, { prompt: "How is it going?" }),
          items: [
            TurnItem.cases.AssistantMessage.make({
              id: "private",
              text: "A) Cedar\nB) Birch",
              folded: true,
            }),
            messageUser("update", "update", "The build passed."),
          ],
        },
      ])
    )?.turns ?? [];

  expect(threadRows(turns, new Set()).map(line)).toEqual([
    "prompt: How is it going?",
    "reply: The build passed.",
  ]);
  expect(threadRows(turns, new Set(), true).map(line)).toContain("reply: A) Cedar\nB) Birch");
});

describe("Watch Turns (ADR 0124)", () => {
  test("fold to one line, showing only what the navigator said with message_user", () => {
    expect(threadRows(turns(), new Set()).map(line)).toEqual([
      "prompt: Run the overhaul",
      "reply: Started.",
      "watch: Checked the lead · 2 times",
      "reply: B2 merged.",
      "prompt: Thanks",
      "reply: Sure.",
    ]);
  });

  test("while one works the line says so", () => {
    expect(threadRows(turns("working"), new Set()).map(line)).toContain(
      "watch: Checking the lead · 2 times"
    );
  });

  test("opening the line shows them in full, prompts and replies", () => {
    const rows = threadRows(turns(), new Set(["t-1:watch"])).map(line);

    expect(rows).toContain("watch: Checked the lead · 2 times (open)");
    expect(rows).toContain("prompt: Lead turn t1 ended…");
    expect(rows).toContain("reply: Thinking aloud");
  });

  test("Developer Mode shows them in full with no fold", () => {
    const rows = threadRows(turns(), new Set(), true).map(line);

    expect(rows.some((row) => row.startsWith("watch:"))).toBe(false);
    expect(rows).toContain("reply: Nothing for the user.");
  });

  test("a decision's text shows too; the user's own Turns never fold", () => {
    const decided =
      applySessionItem(
        null,
        snapshot([
          { turn: turn(0, { prompt: "Mine" }), items: [reply("a", "Ok.")] },
          {
            turn: turn(1, { trigger: watch }),
            items: [messageUser("q", "decision", "Ship B2 now or wait for B3?")],
          },
        ])
      )?.turns ?? [];

    expect(threadRows(decided, new Set()).map(line)).toEqual([
      "prompt: Mine",
      "reply: Ok.",
      "watch: Checked the lead",
      "reply: Ship B2 now or wait for B3?",
    ]);
  });
});
