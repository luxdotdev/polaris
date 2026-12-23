import { describe, expect, test } from "bun:test";
import {
  AgentSession,
  ApprovalRequest,
  DomainEvent,
  ModelId,
  RequestId,
  SessionId,
  SessionStreamItem,
  Subagent,
  SubagentId,
  SubagentSource,
  TurnId,
  TurnItem,
  TurnTrigger,
} from "@polaris/protocol";
import {
  envelope,
  seq,
  session as sessionFixture,
  turnWith,
} from "../../../store/fixtures.testing.ts";
import { asPlain } from "../../../store/plain.ts";
import {
  applySessionItems,
  emptySessionModel,
  type TurnView,
} from "../../../store/sessionModel.ts";
import { triggerPhrase } from "./background.ts";
import { conversationRows, type Folds } from "./conversation.ts";
import { openQuestion } from "./intent.ts";
import { approvalNotice, notices } from "./notices.ts";
import { polarisCard } from "./polarisCard.ts";
import { approvalSession, subagentHarness } from "./polarisSubagent.ts";
import { subagentRoster } from "./subagents.ts";
import { groupTurns } from "./turnGroups.ts";

const at = "2026-12-09T10:00:00.000Z";

const parent = SessionId.make("parent");

const child = SessionId.make("child-neon");

const polaris = SubagentSource.cases.Polaris.make({
  sessionId: child,
  name: "neon",
  harness: "antigravity",
});

const subagent = (source: Subagent["source"], status: Subagent["status"] = "working") => {
  const fields = {
    id: SubagentId.make(source === undefined ? "sub-harness" : "sub-polaris"),
    sessionId: parent,
    turnId: TurnId.make("t0"),
    parentItemId: null,
    title: "Review the parser split",
    agent: source === undefined ? "Explore" : null,
    model: ModelId.make("gemini-4-neon-medium"),
    status,
    startedAt: at,
    endedAt: null,
  };

  return source === undefined ? new Subagent(fields) : new Subagent({ ...fields, source });
};

const view = (
  id: string,
  patch: Parameters<typeof turnWith>[0],
  items: ReadonlyArray<TurnItem> = [],
  subagents: TurnView["subagents"] = []
): TurnView => ({
  turn: turnWith({ id: TurnId.make(id), startedAt: at, ...patch }),
  items,
  live: new Map(),
  subagents,
});

const roster = (...subs: ReadonlyArray<Subagent>) =>
  subagentRoster([
    view(
      "t0",
      { status: "working" },
      [],
      subs.map((s) => ({ subagent: s, items: [], live: new Map() }))
    ),
  ]);

describe("a Polaris Subagent among a Turn's Subagents (ADR 0143)", () => {
  test("its moon takes its own Harness's hue; a Harness's Subagent keeps its parent's", () => {
    expect(subagentHarness(subagent(polaris), "claude")).toBe("antigravity");
    expect(subagentHarness(subagent(SubagentSource.cases.Harness.make({})), "claude")).toBe(
      "claude"
    );
    expect(subagentHarness(subagent(undefined), "claude")).toBe("claude");
  });

  test("the roster names it, carries its Harness and own session, and says it works", () => {
    const rows = roster(subagent(polaris), subagent(undefined)).rows;

    expect(rows.map((r) => [r.agent, r.harness, r.session, r.status])).toEqual([
      ["neon", "antigravity", child, "working"],
      ["Explore", null, null, "Starting"],
    ]);
  });

  test("its card reads its own session: the first prompt is the task, a later one a message", () => {
    const turns = [
      view("c0", { prompt: "Review the parser split", status: "completed" }, [
        TurnItem.cases.AssistantMessage.make({ id: "m0", text: "First pass done" }),
      ]),
      view("c1", { index: 1, prompt: "Check the error paths too", status: "completed" }, [
        TurnItem.cases.AssistantMessage.make({ id: "m1", text: "Error paths are fine." }),
      ]),
    ];

    const card = polarisCard(
      { subagent: subagent(polaris, "completed"), items: [], live: new Map() },
      turns
    );

    expect(card.task).toBe("Review the parser split");
    expect(card.report).toBe("Error paths are fine.");
    expect(
      card.entries.map((e) =>
        e.kind === "item" ? [e.item.kind, "text" in e.item ? e.item.text : ""] : e.kind
      )
    ).toEqual([
      ["message", "First pass done"],
      ["user", "Check the error paths too"],
    ]);
  });
});

describe("its task when only its recent Turns are loaded (ENG-1428)", () => {
  const reported = TurnTrigger.cases.SubagentsReported.make({
    reports: [{ sessionId: child, turnId: TurnId.make("x0"), name: "opus" }],
  });

  const cardOf = (...turns: ReadonlyArray<TurnView>) => {
    const card = polarisCard({ subagent: subagent(polaris), items: [], live: new Map() }, turns);

    return {
      task: card.task,
      messages: card.entries.flatMap((e) =>
        e.kind === "item" && e.item.kind === "user" ? [e.item.text] : []
      ),
    };
  };

  test("the task is the roster's, and the first loaded Turn's prompt a message", () => {
    expect(cardOf(view("c7", { index: 7, prompt: "Now fix the typos" }))).toEqual({
      task: "Review the parser split",
      messages: ["Now fix the typos"],
    });
  });

  test("a first loaded Turn the user didn't send is neither the task nor a message", () => {
    const turn = view("c7", { index: 7, prompt: "<report from opus>", trigger: reported });

    expect(cardOf(turn)).toEqual({ task: "Review the parser split", messages: [] });
  });

  test("Turn 0 is the task wherever it sits among the loaded Turns", () => {
    const later = view("c1", { index: 1, prompt: "Now fix the typos" });
    const first = view("c0", { index: 0, prompt: "Review parser.ts for missed errors" });

    expect(cardOf(later, first)).toEqual({
      task: "Review parser.ts for missed errors",
      messages: ["Now fix the typos"],
    });
  });
});

describe("its report Turn", () => {
  const reported = (n: number) =>
    TurnTrigger.cases.SubagentsReported.make({
      reports: [
        { sessionId: child, turnId: TurnId.make("c0"), name: "neon" },
        ...Array.from({ length: n - 1 }, (_, i) => ({
          sessionId: SessionId.make(`child-${i}`),
          turnId: TurnId.make(`c${i}`),
          name: `opus-${i + 2}`,
        })),
      ],
    });

  test("says how many reported", () => {
    expect(triggerPhrase(reported(1))).toBe("A subagent reported");
    expect(triggerPhrase(reported(3))).toBe("3 subagents reported");
  });

  test("folds into the user's Turn before it as a quiet line, not a prompt", () => {
    const turns = [
      view("t0", { index: 0, prompt: "Get two opinions on the parser", status: "completed" }),
      view("t1", {
        index: 1,
        prompt: "<reports from neon and opus>",
        trigger: reported(2),
        status: "completed",
      }),
    ];

    const folds: Folds = { chosen: new Map(), openFrom: TurnId.make("t0") };
    const rows = conversationRows({ turns, approvals: [], folds });

    expect(groupTurns(turns).map((g) => g.views.length)).toEqual([2]);
    expect(rows.flatMap((r) => (r.kind === "prompt" ? [r.text] : []))).toEqual([
      "Get two opinions on the parser",
    ]);
    expect(rows.flatMap((r) => (r.kind === "trigger" ? [r.text] : []))).toEqual([
      "2 subagents reported",
    ]);
  });
});

describe("its Approval in the parent", () => {
  const request = (kind: ApprovalRequest["kind"] = "command") =>
    new ApprovalRequest({
      id: RequestId.make("r-neon"),
      sessionId: child,
      turnId: TurnId.make("c0"),
      kind,
      title: "Run bun test",
      detail: "bun test",
      options: [],
      openedAt: at,
      subagent: { sessionId: child, name: "neon" },
    });

  test("is tagged with its name and moon, in its own hue", () => {
    const [notice] = notices({
      approvals: [request()],
      working: false,
      todo: null,
      outbox: [],
      contextShare: null,
      contextDismissedAt: null,
      limited: false,
      resetsAt: null,
      subagents: roster(subagent(undefined), subagent(polaris)).rows,
    });

    expect(approvalNotice(request()).asker).toBe("neon");
    expect(notice?.kind === "approval" ? notice.moon : null).toEqual({
      index: 1,
      harness: "antigravity",
    });
  });

  test("is answered on the Subagent's session, and its question on its card, not the composer", () => {
    expect(approvalSession(request(), parent)).toBe(child);
    expect(openQuestion([request("question")], request("question").sessionId)).toBeNull();
  });
});

describe("a Polaris Subagent's report shows once (ENG-1426)", () => {
  const S = SessionStreamItem.cases;
  const E = DomainEvent.cases;
  const event = (n: number, e: DomainEvent) => S.Event.make({ envelope: envelope(n, e) });

  /** Its own feed: a working note, then its final message, folded as the Desktop App folds it. */
  const ownFeed = (final: string) => {
    const turn = turnWith({ id: TurnId.make("c0"), sessionId: child, prompt: "Review it" });

    const items = [
      TurnItem.cases.AssistantMessage.make({ id: "m0", text: "Reading parser.ts" }),
      TurnItem.cases.AssistantMessage.make({ id: "m1", text: final }),
    ];

    return applySessionItems(emptySessionModel, [
      S.Snapshot.make({
        sequence: seq(1),
        session: new AgentSession({ ...asPlain(sessionFixture), id: child }),
        turns: [],
        pendingApprovals: [],
      }),
      S.Synchronized.make({ sequence: seq(1) }),
      event(2, E.TurnStarted.make({ turn })),
      ...items.map((item, n) =>
        event(
          3 + n,
          E.TurnItemCompleted.make({ sessionId: child, turnId: turn.id, item, subagentId: null })
        )
      ),
      event(5, E.TurnEnded.make({ turn: turnWith({ ...asPlain(turn), status: "completed" }) })),
    ]).turns;
  };

  /** The parent's roster row as the Daemon projects it: the final message, cut at 16,000. */
  const projected = (final: string) => {
    const ended = new Subagent({
      ...asPlain(subagent(polaris, "completed")),
      endedAt: at,
      report: final.slice(0, 16_000),
    });

    return applySessionItems(emptySessionModel, [
      S.Snapshot.make({
        sequence: seq(1),
        session: new AgentSession({ ...asPlain(sessionFixture), id: parent }),
        turns: [],
        pendingApprovals: [],
      }),
      S.Synchronized.make({ sequence: seq(1) }),
      event(
        2,
        E.TurnStarted.make({ turn: turnWith({ id: TurnId.make("t0"), sessionId: parent }) })
      ),
      event(3, E.SubagentStarted.make({ subagent: subagent(polaris) })),
      event(4, E.SubagentEnded.make({ subagent: ended })),
    ]).turns[0]?.subagents[0];
  };

  test.each([
    ["a short final message", "Error paths are fine.\n"],
    ["a final message past the Daemon's cut", `Findings:\n${"x".repeat(20_000)}`],
  ])("%s is the report, whole, and not also the transcript's last message", (_, final) => {
    const row = projected(final);

    if (row === undefined) throw new Error("the roster row didn't fold");
    const card = polarisCard(row, ownFeed(final));

    const shown = card.entries.flatMap((e) =>
      e.kind === "item" && "text" in e.item ? [e.item.text] : []
    );

    expect(card.report).toBe(final);
    expect(shown).toEqual(["Reading parser.ts"]);
  });

  test("before its own feed loads, the report is the parent's capped copy", () => {
    const final = `Findings:\n${"x".repeat(20_000)}`;
    const row = projected(final);

    if (row === undefined) throw new Error("the roster row didn't fold");

    expect(polarisCard(row, []).report).toBe(final.slice(0, 16_000));
  });
});
