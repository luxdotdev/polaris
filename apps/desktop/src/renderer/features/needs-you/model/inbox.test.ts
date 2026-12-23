import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import { describe, expect, test } from "bun:test";
import {
  Actor,
  PersonId,
  ShareId,
  ApprovalDecision,
  DomainEvent,
  EventEnvelope,
  HostStreamItem,
  RequestId,
  SessionId,
  SessionSummary,
  Worktree,
  WorktreeId,
} from "@polaris/protocol";
import { at, seq, workspace } from "../../../store/fixtures.testing.ts";
import { applyHostItems, emptyHostModel, type HostModel } from "../../../store/hostModel.ts";
import { ANSWERED_FOR_MS, answeredLine, buildInbox, inboxKey } from "./inbox.ts";
import { host, hostModel, minutes, request, sessionWith } from "./inbox.testing.ts";
import { quietFact } from "./quiet.ts";
import { toSummary } from "./summary.ts";

const H = HostStreamItem.cases;

const E = DomainEvent.cases;

const now = Date.parse(minutes(60));

const inbox = (models: Record<string, HostModel>, answeredHere: ReadonlySet<string> = new Set()) =>
  buildInbox({
    hosts: [host("local", "Vega Studio"), host("vm", "Linux VM")],
    models,
    now,
    answeredHere,
  });

describe("Needs You inbox", () => {
  test("waiting sessions across Hosts, oldest request first, one card per session", () => {
    const local = hostModel([
      {
        session: sessionWith("a", { state: "needs-you" }),
        pending: [request("r2", "a", minutes(20)), request("r1", "a", minutes(5))],
      },
      { session: sessionWith("b", { state: "working" }) },
    ]);

    const vm = hostModel([
      {
        session: sessionWith("c", { state: "needs-you" }),
        pending: [request("r3", "c", minutes(1), "question")],
      },
    ]);

    const result = inbox({ local, vm });

    expect(result.waiting.map((w) => `${w.hostKey}/${w.entry.session.id}`)).toEqual([
      "vm/c",
      "local/a",
    ]);
    expect(result.waiting[1]?.requests.map((r) => String(r.id))).toEqual(["r1", "r2"]);
    expect(result.waiting[1]).toMatchObject({ hostLabel: "Vega Studio", workspace: "proof" });
    expect(result.count).toBe(2);
  });

  test("a session shared with you asks you as a contributor, and only shows as a commenter", () => {
    const seed = [
      { session: sessionWith("s", { state: "needs-you" }), pending: [request("r", "s", at)] },
    ];

    const shared = (watching: ReadonlySet<string>) =>
      buildInbox({
        hosts: [host("local", "Vega Studio"), host("shared-abc", "Octocat's Vega Studio")],
        models: { local: hostModel([]), "shared-abc": hostModel(seed) },
        now,
        answeredHere: new Set(),
        watching,
      });

    const contributor = shared(new Set());
    const commenter = shared(new Set([inboxKey("shared-abc", "s")]));

    expect([contributor.waiting.map((w) => w.hostLabel), contributor.count]).toEqual([
      ["Octocat's Vega Studio"],
      1,
    ]);
    expect([commenter.waiting, commenter.count]).toEqual([[], 0]);
  });

  test("the same session id on two Hosts is two sessions", () => {
    const seed = [
      { session: sessionWith("s", { state: "needs-you" }), pending: [request("r", "s", at)] },
    ];

    const result = inbox({ local: hostModel(seed), vm: hostModel(seed) });

    expect(new Set(result.waiting.map((w) => w.key)).size).toBe(2);
    expect(result.count).toBe(2);
  });

  test("also waiting: Failed, In Terminal, and an Interrupted Turn after a restart", () => {
    const local = hostModel([
      {
        session: sessionWith("f", {
          state: "failed",
          lastError: "out of memory",
          updatedAt: minutes(3),
        }),
      },
      { session: sessionWith("t", { state: "in-terminal", updatedAt: minutes(2) }) },
      { session: sessionWith("i", { state: "needs-you", updatedAt: minutes(1) }) },
      { session: sessionWith("x", { state: "archived" }) },
    ]);

    const result = inbox({ local });

    expect(result.also.map((a) => `${a.entry.session.id}:${a.kind}`)).toEqual([
      "f:failed",
      "i:interrupted",
      "t:in-terminal",
    ]);
    expect(result.waiting).toEqual([]);
    // Only Needs You counts: the Interrupted Turn, not Failed or In Terminal.
    expect(result.count).toBe(1);
  });

  test("an answer from another device shows for a minute; one from here doesn't", () => {
    const pending = request("r1", "a", minutes(59));

    const base = hostModel([
      { session: sessionWith("a", { state: "needs-you" }), pending: [pending] },
    ]);

    const resolve = (resolvedBy: string, occurredAt: string) =>
      applyHostItems(base, [
        H.Event.make({
          envelope: new EventEnvelope({
            sequence: seq(2),
            occurredAt,
            commandId: null,
            event: E.ApprovalResolved.make({
              sessionId: SessionId.make("a"),
              requestId: RequestId.make("r1"),
              decision: ApprovalDecision.cases.Allow.make({ remember: false }),
              resolvedBy,
            }),
          }),
        }),
      ]);

    const elsewhere = inbox({ local: resolve("Mac mini", minutes(59.5)) });

    expect(elsewhere.waiting).toEqual([]);
    expect(elsewhere.answered.map((a) => [a.resolution.resolvedBy, a.resolution.decision])).toEqual(
      [["Mac mini", "Allow"]]
    );
    expect(
      inbox(
        { local: resolve("Mac mini", minutes(59.5)) },
        new Set([hostApprovalKey("local", pending)])
      ).answered
    ).toEqual([]);
    expect(inbox({ local: resolve("Daemon", minutes(59.5)) }).answered).toEqual([]);
    expect(
      inbox({ local: resolve("Mac mini", new Date(now - ANSWERED_FOR_MS - 1).toISOString()) })
        .answered
    ).toEqual([]);
  });

  test("a Teammate's answer names them; a device's names the device", () => {
    const pending = request("r1", "a", minutes(59));

    const base = hostModel([
      { session: sessionWith("a", { state: "needs-you" }), pending: [pending] },
    ]);

    const maya = Actor.cases.Teammate.make({
      shareId: ShareId.make("share-maya"),
      personId: PersonId.make("person-maya"),
      name: "Maya Chen",
    });

    const answered = (resolvedBy: string, actor: Actor | null) =>
      inbox({
        local: applyHostItems(base, [
          H.Event.make({
            envelope: new EventEnvelope({
              sequence: seq(2),
              occurredAt: minutes(59.5),
              commandId: null,
              event: E.ApprovalResolved.make({
                sessionId: SessionId.make("a"),
                requestId: RequestId.make("r1"),
                decision: ApprovalDecision.cases.Allow.make({ remember: false }),
                resolvedBy,
                actor,
              }),
            }),
          }),
        ]),
      }).answered.map((a) => answeredLine(a.resolution));

    expect(answered("Maya Chen", maya)).toEqual(["Approved by Maya Chen"]);
    expect(answered("Lucas's iPhone", null)).toEqual(["Approved on Lucas's iPhone"]);
  });

  test("the summary for the main process lists waiting and interrupted sessions", () => {
    const local = hostModel([
      {
        session: sessionWith("a", { state: "needs-you" }),
        pending: [request("r1", "a", at, "question")],
      },
      { session: sessionWith("i", { state: "needs-you" }) },
      { session: sessionWith("f", { state: "failed" }) },
    ]);

    const summary = toSummary({ inbox: inbox({ local }), focused: null });

    expect(summary.count).toBe(2);
    expect(summary.sessions.map((s) => [s.sessionId, s.requests.length, s.harness])).toEqual([
      ["a", 1, "Claude Code"],
      ["i", 0, "Claude Code"],
    ]);
  });
});

describe("the quiet inbox", () => {
  test("says what is running, without a trailing period", () => {
    const working = hostModel([{ session: sessionWith("w", { state: "working" }) }]);
    const idle = hostModel([{ session: sessionWith("i", { state: "idle" }) }]);

    expect(quietFact({ hosts: 2, models: [working, idle] })).toBe("1 session working on 2 hosts");
    expect(quietFact({ hosts: 1, models: [idle] })).toBe("1 session on 1 host, none waiting");
    expect(quietFact({ hosts: 1, models: [] })).toBe("No agent sessions yet");
  });
});

describe("where a waiting session runs", () => {
  test("names its Worktree's branch, else the main checkout's", () => {
    const withBranch = applyHostItems(emptyHostModel, [
      H.Snapshot.make({
        sequence: seq(1),
        workspaces: [workspace],
        worktrees: [
          new Worktree({
            id: WorktreeId.make("main"),
            workspaceId: workspace.id,
            path: workspace.path,
            branch: "main",
            head: "abc1234",
            createdBySessionId: null,
            isMain: true,
          }),
          new Worktree({
            id: WorktreeId.make("login"),
            workspaceId: workspace.id,
            path: "/code/app.worktrees/login",
            branch: "fix/login",
            head: "def5678",
            createdBySessionId: null,
            isMain: false,
          }),
        ],
        sessions: [
          new SessionSummary({
            session: sessionWith("b", { state: "needs-you", worktreeId: WorktreeId.make("login") }),
            pendingApprovals: [request("r2", "b", at)],
            lastTurnPreview: null,
            subagents: [],
          }),
          new SessionSummary({
            session: sessionWith("a", { state: "needs-you" }),
            pendingApprovals: [request("r1", "a", at)],
            lastTurnPreview: null,
            subagents: [],
          }),
        ],
      }),
    ]);

    const branches = inbox({ local: withBranch }).waiting.map((w) => [
      String(w.entry.session.id),
      w.branch,
    ]);

    expect(Object.fromEntries(branches)).toEqual({ a: "main", b: "fix/login" });
  });
});
