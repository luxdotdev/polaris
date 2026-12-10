import { describe, expect, test } from "bun:test";
import {
  DomainEvent,
  ModelId,
  Sequence,
  SessionId,
  SessionStreamItem,
  Subagent,
  SubagentDetail,
  SubagentId,
  SubagentSource,
  TurnDetail,
  TurnItem,
} from "@polaris/protocol";
import { at, event, session, sessionId, snapshot, turn } from "./daemon.testing.ts";
import { applySessionItem, type SessionFold } from "./fold.ts";
import { threadRows, type ThreadRow } from "./rows.ts";

const neon = SubagentSource.cases.Polaris.make({
  sessionId: SessionId.make("child"),
  name: "neon",
  harness: "antigravity",
});

const helper = (
  id: string,
  fields: Partial<ConstructorParameters<typeof Subagent>[0]> = {},
  turnIndex = 0
) =>
  new Subagent({
    id: SubagentId.make(id),
    sessionId,
    turnId: turn(turnIndex).id,
    parentItemId: null,
    title: `Review ${id}`,
    agent: "Explore",
    model: null,
    status: "working",
    startedAt: at,
    endedAt: null,
    ...fields,
  });

const fold = (...items: ReadonlyArray<SessionStreamItem>): SessionFold | null =>
  items.reduce<SessionFold | null>(applySessionItem, null);

const rowsOf = (state: SessionFold | null) => threadRows(state?.turns ?? [], new Set());

const lineOf = (row: ThreadRow) =>
  row.kind === "subagent"
    ? `subagent ${row.subagent.name} ${row.subagent.state} ${row.subagent.harness ?? "parent"} moon ${row.subagent.moon}`
    : row.kind;

const ended = turn(0, { prompt: "Review the diff" });

const replied = snapshot([
  {
    turn: ended,
    items: [TurnItem.cases.AssistantMessage.make({ id: "m", text: "Started neon." })],
  },
]);

describe("Subagent rows", () => {
  test("a Polaris Subagent shows under its Turn in its own Harness, before the receipt", () => {
    const state = fold(
      replied,
      event(
        2,
        DomainEvent.cases.SubagentStarted.make({
          subagent: helper("a", { source: neon, model: ModelId.make("gemini-4-neon") }),
        })
      )
    );

    const rows = rowsOf(state);

    expect(rows.map(lineOf)).toEqual([
      "prompt",
      "reply",
      "subagent neon working antigravity moon 0",
      "receipt",
    ]);
    expect(rows.find((row) => row.kind === "subagent")).toMatchObject({
      subagent: { title: "Review a", model: "gemini-4-neon", report: null },
    });
  });

  test("its report appears once it ends, in the same place", () => {
    const started = fold(
      replied,
      event(2, DomainEvent.cases.SubagentStarted.make({ subagent: helper("a", { source: neon }) }))
    );

    // Rows are cached per Turn: the ended Subagent must still reach them.
    expect(rowsOf(started).find((row) => row.kind === "subagent")).toMatchObject({
      subagent: { state: "working" },
    });

    const done = applySessionItem(
      started,
      event(
        3,
        DomainEvent.cases.SubagentEnded.make({
          subagent: helper("a", {
            source: neon,
            status: "completed",
            endedAt: at,
            report: "  No blocking issues.  ",
          }),
        })
      )
    );

    const rows = rowsOf(done).filter((row) => row.kind === "subagent");

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ subagent: { state: "done", report: "No blocking issues." } });
  });

  test("a report is held back while it works and a blank one is none", () => {
    const state = fold(
      replied,
      event(
        2,
        DomainEvent.cases.SubagentStarted.make({
          subagent: helper("a", { report: "Interim notes" }),
        })
      ),
      event(
        3,
        DomainEvent.cases.SubagentStarted.make({
          subagent: helper("b", { status: "failed", endedAt: at, report: "  " }),
        })
      )
    );

    expect(
      rowsOf(state).flatMap((row) => (row.kind === "subagent" ? [row.subagent.report] : []))
    ).toEqual([null, null]);
  });

  test("a snapshot gives each Turn its own Subagents, moons counted across the session", () => {
    const opened = SessionStreamItem.cases.Snapshot.make({
      sequence: Sequence.make(1),
      session: session({ turnCount: 2 }),
      turns: [0, 1].map(
        (index) =>
          new TurnDetail({
            turn: turn(index),
            items: [],
            subagents: [
              new SubagentDetail({
                subagent: helper(`h${index}`, { status: "interrupted", endedAt: at }, index),
                items: [],
              }),
            ],
          })
      ),
      pendingApprovals: [],
    });

    expect(
      rowsOf(fold(opened)).flatMap((row) =>
        row.kind === "subagent" ? [`${row.turnId} ${lineOf(row)}`] : []
      )
    ).toEqual([
      `${turn(0).id} subagent Explore stopped parent moon 0`,
      `${turn(1).id} subagent Explore stopped parent moon 1`,
    ]);
  });
});
