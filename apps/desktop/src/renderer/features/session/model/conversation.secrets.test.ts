/** ENG-1207: two Secret Requests, settled while shown, from a Daemon that names no call. */
import { describe, expect, test } from "bun:test";
import {
  ApprovalDecision,
  ApprovalRequest,
  DomainEvent,
  RequestId,
  SessionStreamItem,
  TurnDetail,
  TurnItem,
} from "@polaris/protocol";
import {
  envelope,
  seq,
  session,
  sessionId,
  turn,
  turnId,
  turnWith,
} from "../../../store/fixtures.testing.ts";
import { applySessionItems, emptySessionModel } from "../../../store/sessionModel.ts";
import { conversationRows, type Row } from "./conversation.ts";

const S = SessionStreamItem.cases;

const E = DomainEvent.cases;

const I = TurnItem.cases;

const ID = "GitHub OAuth app client ID (dev)";

const SECRET = "GitHub OAuth app client secret (dev)";

/** As the Daemon recorded them in session 87910ec0: no `callId`. */
const request = (id: string, title: string) =>
  new ApprovalRequest({
    id: RequestId.make(id),
    sessionId,
    turnId,
    kind: "secret",
    title,
    detail: "For the live rig's Account Server sign-in.",
    options: [],
    questions: [],
    subagentId: null,
    placeholder: null,
    expiresAt: "2026-12-05T19:20:08.429Z",
    openedAt: "2026-12-05T18:50:08.429Z",
  });

const call = (id: string, label: string) =>
  I.ToolCall.make({
    id,
    name: "mcp__polaris__request_secret",
    input: { label, reason: "For the live rig", timeoutSeconds: 1800 },
    output: "Saved. The secret is in /tmp/secrets/abc, readable by your commands for 24 hours.",
    status: "completed",
  });

const first = request("secret-9b4dea48", ID);

const second = request("secret-02f5afd4", SECRET);

const callA = call("toolu_A", ID);

const callB = call("toolu_B", SECRET);

const reply = I.AssistantMessage.make({ id: "m1", text: "The rig is up." });

const event = (n: number, e: DomainEvent) => S.Event.make({ envelope: envelope(n, e) });

const resolved = (id: string) =>
  E.ApprovalResolved.make({
    sessionId,
    requestId: RequestId.make(id),
    decision: ApprovalDecision.cases.Provided.make({}),
    resolvedBy: "Lucas-Mac-Studio",
  });

const done = (item: TurnItem) =>
  E.TurnItemCompleted.make({ sessionId, turnId, item, subagentId: null });

/** The Turn's events in the Daemon's order: each request settles before its call completes. */
const live = applySessionItems(emptySessionModel, [
  S.Snapshot.make({ sequence: seq(1), session, turns: [], pendingApprovals: [] }),
  S.Synchronized.make({ sequence: seq(1) }),
  event(2, E.TurnStarted.make({ turn })),
  event(3, E.ApprovalRequested.make({ request: first })),
  event(4, resolved(first.id)),
  event(5, done(callA)),
  event(6, E.ApprovalRequested.make({ request: second })),
  event(7, resolved(second.id)),
  event(8, done(callB)),
  event(9, done(reply)),
]);

/** A resync: the Daemon's Snapshot of the ended Turn, then re-rendered. */
const resynced = applySessionItems(live, [
  S.Snapshot.make({
    sequence: seq(9),
    session,
    turns: [
      new TurnDetail({
        turn: turnWith({ status: "completed" }),
        items: [callA, callB, reply],
        subagents: [],
      }),
    ],
    pendingApprovals: [],
  }),
  S.Synchronized.make({ sequence: seq(9) }),
]);

const rowsOf = (model: typeof live) =>
  conversationRows({
    turns: model.turns,
    approvals: model.pendingApprovals,
    settledSecrets: model.settledSecrets ?? [],
  });

/** Item ids and approval keys, in row order. */
const keyed = (rows: ReadonlyArray<Row>) =>
  rows.flatMap((r) => {
    if (r.kind === "approval") return [`approval:${r.request.id}`];

    return r.kind === "item" && r.entry.kind === "item" ? [r.entry.item.id] : [];
  });

describe("each Secret Request yields one card (ENG-1207)", () => {
  test.each([
    ["while shown", live],
    ["after a resync", resynced],
    ["after a reload", { ...resynced, settledSecrets: [] }],
  ])("%s", (_, model) => {
    const rows = rowsOf(model);
    const cards = rows.flatMap((r) => (r.kind === "approval" ? [r.request.title] : []));

    expect(cards).toEqual([ID, SECRET]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
  });

  test("each card follows the call that asked", () => {
    expect(keyed(rowsOf(resynced))).toEqual([
      "toolu_A",
      `approval:${first.id}`,
      "toolu_B",
      `approval:${second.id}`,
      "m1",
    ]);
  });

  test("a request both pending and settled reaches the list once", () => {
    const rows = conversationRows({
      turns: resynced.turns,
      approvals: [second],
      settledSecrets: resynced.settledSecrets ?? [],
    });

    expect(rows.filter((r) => r.kind === "approval" && r.request.id === second.id)).toHaveLength(1);
  });
});
