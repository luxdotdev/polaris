import { describe, expect, test } from "bun:test";
import {
  ApprovalRequest,
  ConstellationId,
  DomainEvent,
  HostStreamItem,
  RequestId,
  SessionSummary,
  Subagent,
  SubagentId,
  TurnId,
  TurnItem,
  TurnTrigger,
} from "@polaris/protocol";
import { applyHostItems, emptyHostModel } from "../../../store/hostModel.ts";
import {
  approval,
  envelope,
  seq,
  session,
  sessionId,
  turnWith,
  workspace,
} from "../../../store/fixtures.testing.ts";
import type { TurnView } from "../../../store/sessionModel.ts";
import { shownState } from "../../../routes/topBar.ts";
import { conversationRows, type Folds, type Row } from "./conversation.ts";
import { triggerPhrase } from "./background.ts";
import { findSubagent } from "./subagents.ts";
import { rowEntry, watchRunKey, watchRunLabel } from "./watchRuns.ts";

const I = TurnItem.cases;

const watch = TurnTrigger.cases.WatchTurn.make({
  constellationId: ConstellationId.make("c1"),
  leadTurnIds: [TurnId.make("lead-1")],
  sinceRevision: 3,
});

const view = (
  index: number,
  items: ReadonlyArray<TurnItem>,
  options: { readonly watching?: boolean; readonly status?: "working" | "completed" } = {}
): TurnView => ({
  turn: turnWith({
    id: TurnId.make(`t${index}`),
    index,
    prompt: options.watching === true ? "The lead's Turn ended" : `prompt ${index}`,
    trigger: options.watching === true ? watch : null,
    status: options.status ?? "completed",
  }),
  items,
  live: new Map(),
  subagents: [],
});

const said = (id: string, kind: "update" | "decision", text: string, declined = false) =>
  I.ToolCall.make({
    id,
    name: "mcp__polaris__message_user",
    input: { kind, text },
    output: null,
    status: declined ? "declined" : "completed",
  });

const reply = (id: string, text: string) => I.AssistantMessage.make({ id, text });

const looked = (id: string) =>
  I.ToolCall.make({
    id,
    name: "mcp__polaris__status",
    input: {},
    output: null,
    status: "completed",
  });

// t0 the user's, t1–t3 Watch Turns, t4 the user's, t5 a Watch Turn.
const turns = [
  view(0, [reply("m0", "Started the constellation")]),
  view(1, [looked("s1"), reply("m1", "Nothing new")], { watching: true }),
  view(2, [looked("s2"), said("u2", "update", "A1 landed; two tasks left")], { watching: true }),
  view(
    3,
    [said("u3", "decision", "Ship A2 or wait for review?"), said("x3", "update", "no", true)],
    {
      watching: true,
    }
  ),
  view(4, [reply("m4", "Thanks")]),
  view(5, [looked("s5")], { watching: true, status: "working" }),
];

const allOpen: Folds = { chosen: new Map(), openFrom: "t0" };

const texts = (rows: ReadonlyArray<Row>) =>
  rows.map((row) => {
    if (row.kind === "watch") return `watch: ${watchRunLabel(row)}`;

    if (row.kind === "item" && row.entry.kind === "item" && row.entry.item.kind === "message")
      return `said: ${row.entry.item.text}`;

    return row.kind;
  });

test("a user-started Navigator Turn keeps the prompt and the message_user update, not plain prose", () => {
  const privateReply = I.AssistantMessage.make({
    id: "private",
    text: "A) Cedar\nB) Birch",
    folded: true,
  });

  const turns = [view(0, [privateReply, said("update", "update", "The build passed.")])];

  expect(texts(conversationRows({ turns, approvals: [] }))).toEqual([
    "prompt",
    "said: The build passed.",
  ]);
  expect(texts(conversationRows({ turns, approvals: [], developerMode: true }))).toContain(
    "said: A) Cedar\nB) Birch"
  );

  const folds: Folds = { chosen: new Map([["t0", false]]), openFrom: "t0" };
  expect(
    conversationRows({ turns, approvals: [], folds }).find((r) => r.kind === "summary")
  ).toMatchObject({ summary: "prompt 0" });
});

test.each([null, "agent"])(
  "a Navigator Subagent (%s) folds its transcript and report",
  (parent) => {
    const choices = "A) Cedar\nB) Birch";
    const interim = I.AssistantMessage.make({ id: "interim", text: "Two options", folded: true });
    const report = I.AssistantMessage.make({ id: "private", text: choices, folded: true });

    const call = I.ToolCall.make({
      id: "agent",
      name: "Agent",
      input: {},
      output: choices,
      status: "completed",
    });

    const turn = view(0, parent === null ? [report] : [call, report]);

    const turns = [
      {
        ...turn,
        subagents: [
          {
            subagent: new Subagent({
              id: SubagentId.make("worker"),
              sessionId: turn.turn.sessionId,
              turnId: turn.turn.id,
              parentItemId: parent,
              title: "Check the options",
              agent: null,
              model: null,
              status: "completed",
              startedAt: turn.turn.startedAt,
              endedAt: turn.turn.endedAt,
              report: null,
            }),
            items: [interim, report],
            live: new Map(),
          },
        ],
      },
    ];

    const cards = (developerMode: boolean) =>
      conversationRows({ turns, approvals: [], developerMode }).flatMap((row) =>
        row.kind === "item" && row.entry.kind === "subagent" ? [row.entry.card] : []
      );

    const folded = { report: null, entries: [] };

    const inspected = {
      report: choices,
      entries: [{ kind: "item", item: { kind: "message", text: interim.text } }],
    };

    expect(cards(false)).toMatchObject([folded]);
    expect(cards(true)).toMatchObject([inspected]);
    expect(findSubagent(turns, "worker")?.card).toMatchObject(folded);
    expect(findSubagent(turns, "worker", true)?.card).toMatchObject(inspected);
  }
);

describe("a Navigator's Watch Turns fold into one disclosure per run", () => {
  test("each run is one row, and only what message_user said shows under it", () => {
    expect(texts(conversationRows({ turns, approvals: [], folds: allOpen }))).toEqual([
      "prompt",
      "said: Started the constellation",
      "watch: Checked the lead · 3 times",
      "said: A1 landed; two tasks left",
      "said: Ship A2 or wait for review?",
      "prompt",
      "said: Thanks",
      "watch: Checking the lead",
    ]);
  });

  test("the decision's question card stays in a folded run", () => {
    const question = new ApprovalRequest({
      sessionId,
      detail: null,
      options: [],
      openedAt: approval.openedAt,
      id: RequestId.make("navigator-decision-1"),
      turnId: TurnId.make("t3"),
      kind: "question",
      title: "Ship A2 or wait for review?",
    });

    const rows = conversationRows({ turns, approvals: [question], folds: allOpen });
    const card = rows.findIndex((r) => r.kind === "approval");

    expect(texts(rows).slice(card - 1, card + 2)).toEqual([
      "said: Ship A2 or wait for review?",
      "approval",
      "prompt",
    ]);
  });

  test("opening a run shows its Watch Turns in full", () => {
    const folds: Folds = { chosen: new Map([[watchRunKey("t1"), true]]), openFrom: "t0" };
    const rows = conversationRows({ turns, approvals: [], folds });
    const start = rows.findIndex((r) => r.kind === "watch");

    expect(texts(rows).slice(start, start + 5)).toEqual([
      "watch: Checked the lead · 3 times",
      "trigger",
      "item",
      "said: Nothing new",
      "trigger",
    ]);
  });

  test("with Developer Mode on, Watch Turns show in full and nothing folds", () => {
    const rows = conversationRows({ turns, approvals: [], folds: allOpen, developerMode: true });

    expect(rows.some((r) => r.kind === "watch")).toBe(false);
    expect(rows.filter((r) => r.kind === "trigger").map((r) => r.turnId)).toEqual([
      "t1",
      "t2",
      "t3",
      "t5",
    ]);
    expect(texts(rows)).toContain("said: Nothing new");
  });

  test("a Watch Turn shown in full opens with what woke it", () => {
    expect(triggerPhrase(watch)).toBe("Checked the lead");
  });
});

describe("a session row during a Watch Turn", () => {
  const E = DomainEvent.cases;
  const H = HostStreamItem.cases;
  const event = (n: number, e: DomainEvent) => H.Event.make({ envelope: envelope(n, e) });

  const working = (trigger: typeof watch | null) => {
    const model = applyHostItems(
      emptyHostModel,
      structuredClone([
        H.Snapshot.make({
          sequence: seq(3),
          workspaces: [workspace],
          worktrees: [],
          sessions: [
            new SessionSummary({
              session,
              pendingApprovals: [],
              lastTurnPreview: null,
              subagents: [],
            }),
          ],
        }),
        event(4, E.SessionStateChanged.make({ sessionId, state: "working", reason: null })),
        event(5, E.TurnStarted.make({ turn: turnWith({ id: TurnId.make("t9"), trigger }) })),
      ])
    );

    // SAFETY: the snapshot lists `session`.
    return model.sessions.get(sessionId) as NonNullable<ReturnType<typeof model.sessions.get>>;
  };

  test("reads Idle while the Session State stays Working", () => {
    const entry = working(watch);

    expect(entry.session.state).toBe("working");
    expect(shownState(rowEntry(entry))).toBe("idle");
  });

  test("reads Working during any other Turn", () => {
    expect(shownState(rowEntry(working(null)))).toBe("working");
  });
});
