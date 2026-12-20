import { describe, expect, test } from "bun:test";
import {
  ApprovalRequest,
  DomainEvent,
  RequestId,
  SessionId,
  type SessionState,
  type TurnStatus,
} from "@polaris/protocol";
import { Predicate } from "effect";
import {
  type ComposerMode,
  composerMode,
  composerRests,
  sendControl,
  submitCommand,
} from "./composer.ts";
import { at, event, finding, request, sessionId, snapshot, turn } from "./daemon.testing.ts";
import { applySessionItem, latestSecretOutcome, type SessionFold } from "./fold.ts";
import { type Suggestion, suggestions } from "./suggestions.ts";

const question = new ApprovalRequest({
  id: RequestId.make("r-1"),
  sessionId,
  turnId: turn(0).id,
  kind: "question",
  title: "Which base?",
  detail: null,
  options: [],
  openedAt: at,
});

describe("composer mode", () => {
  test.each<[string, SessionState, TurnStatus | null, boolean, ComposerMode["kind"]]>([
    ["idle sends a Turn", "idle", "completed", true, "send"],
    ["working steers where the Host can", "working", "working", true, "steer"],
    ["working queues where it can't", "working", "working", false, "queue"],
    ["archived can't send", "archived", "completed", true, "blocked"],
  ])("%s", (_, state, lastTurn, canSteer, kind) => {
    expect(composerMode({ state, lastTurn, pendingApprovals: [], canSteer }).kind).toBe(kind);
  });

  test("an open question is answered from the composer", () => {
    const mode = composerMode({
      state: "needs-you",
      lastTurn: "working",
      pendingApprovals: [question],
      canSteer: true,
    });

    const command = submitCommand(mode, sessionId, " main ");

    expect(command?._tag).toBe("RespondToApproval");
  });

  test("a text answer waits for staged files to be removed", () => {
    const input = {
      mode: { kind: "answer" as const, request: question },
      text: "main",
      working: true,
      holding: false,
      away: true,
    };

    expect(sendControl({ ...input, staged: true })).toMatchObject({
      disabled: true,
      notice: "Remove the attachments to send a text answer",
    });
    expect(sendControl({ ...input, staged: false })).toMatchObject({
      disabled: false,
      notice: null,
    });
  });

  test("a Polaris Subagent's question shown in its parent's thread is answered to the Subagent", () => {
    const child = SessionId.make("s-child");

    const mode = composerMode({
      state: "needs-you",
      lastTurn: "working",
      pendingApprovals: [request({ kind: "question", title: "Which base?", sessionId: child })],
      canSteer: true,
    });

    const command = submitCommand(mode, sessionId, "main");

    expect(Predicate.isTagged(command, "RespondToApproval") && command.sessionId).toBe(child);
  });

  test("typed text never answers an open secret: the composer waits for its card", () => {
    const secret = new ApprovalRequest({
      id: RequestId.make("r-2"),
      sessionId,
      turnId: turn(0).id,
      kind: "secret",
      title: "API key",
      detail: null,
      options: [],
      openedAt: at,
    });

    const mode = composerMode({
      state: "needs-you",
      lastTurn: "working",
      pendingApprovals: [secret],
      canSteer: true,
    });

    expect(mode.kind).toBe("blocked");
    expect(submitCommand(mode, sessionId, "sk-live-123")).toBeNull();
  });

  test("queue mode never sends straight away", () => {
    expect(submitCommand({ kind: "queue" }, sessionId, "after this")).toBeNull();
  });
});

describe("suggested chips appear only in the states DESIGN.md allows", () => {
  const critical = finding();
  const high = finding({ severity: "high" });
  const dismissed = finding({ status: "dismissed" });

  test.each<
    [string, SessionState, TurnStatus | null, ReturnType<typeof finding>[], Suggestion["kind"][]]
  >([
    ["working with an open Critical: fix only", "working", "working", [critical], ["fix"]],
    [
      "finished with an open Critical: fix and review",
      "idle",
      "completed",
      [critical],
      ["fix", "review"],
    ],
    ["finished, no Critical: review only", "idle", "completed", [high], ["review"]],
    ["a dismissed Critical isn't open", "idle", "completed", [dismissed], ["review"]],
    ["working, no Critical: nothing", "working", "working", [], []],
    ["a failed Turn didn't finish: nothing", "failed", "failed", [], []],
    ["interrupted: nothing", "idle", "interrupted", [], []],
  ])("%s", (_, state, lastTurn, findings, kinds) => {
    expect(suggestions({ state, lastTurn, findings }).map((chip) => chip.kind)).toEqual(kinds);
  });
});

describe("the one-line composer in folded landscape (MR-1c)", () => {
  const rest = {
    oneLine: true,
    focused: false,
    text: "",
    requests: 0,
    attachments: 0,
    notice: false,
    settled: false,
  };

  test("rests on one line until the field has focus", () => {
    expect(composerRests(rest)).toBe(true);
    expect(composerRests({ ...rest, focused: true })).toBe(false);
  });

  test("a draft or an open request keeps it open", () => {
    expect(composerRests({ ...rest, text: "Now the timeline" })).toBe(false);
    expect(composerRests({ ...rest, requests: 1 })).toBe(false);
  });

  test("an attachment or a notice opens it, so neither hides at rest", () => {
    expect(composerRests({ ...rest, attachments: 1 })).toBe(false);
    expect(composerRests({ ...rest, notice: true })).toBe(false);
  });

  test("the last Secret Request settling keeps its line open, though nothing is pending", () => {
    const secret = request({ kind: "secret", title: "Tailscale auth key", detail: "To join" });
    const working = turn(1, { status: "working" });

    const settled = [
      snapshot([{ turn: working }], {}, [secret]),
      event(
        2,
        DomainEvent.cases.ApprovalWithdrawn.make({
          sessionId,
          requestId: secret.id,
          withdrawnBy: "daemon",
          reason: "timed out",
        })
      ),
    ].reduce<SessionFold | null>(applySessionItem, null);

    expect(settled?.pendingApprovals).toEqual([]);
    expect(
      composerRests({
        ...rest,
        requests: settled?.pendingApprovals.length ?? 0,
        settled: settled !== null && latestSecretOutcome(settled) !== null,
      })
    ).toBe(false);
  });

  test("portrait and a regular iPhone keep the full composer", () => {
    expect(composerRests({ ...rest, oneLine: false })).toBe(false);
  });
});

describe("Send and Stop, at rest as when open", () => {
  const idle = { mode: { kind: "steer" } as const, text: "", working: true, holding: false };

  test("a working Turn with an empty field offers Stop, ready to press", () => {
    expect(sendControl({ ...idle, away: false })).toMatchObject({ stop: true, disabled: false });
  });

  test("a permission blocking a typed steer leaves Stop on the composer", () => {
    const mode = composerMode({
      state: "needs-you",
      lastTurn: "working",
      pendingApprovals: [request()],
      canSteer: true,
    });

    expect(sendControl({ ...idle, mode, text: "keep the change", away: false })).toMatchObject({
      editable: false,
      stop: true,
      disabled: false,
      queue: false,
    });
  });

  test("Stop waits while the Host is away: it can't reach it", () => {
    expect(sendControl({ ...idle, away: true })).toMatchObject({ stop: true, disabled: true });
  });

  test("with nothing working and nothing typed, Send is off", () => {
    expect(
      sendControl({ mode: { kind: "send" }, text: "", working: false, holding: false, away: false })
    ).toMatchObject({ stop: false, disabled: true, label: "Send" });
  });

  test("a queued follow-up is labelled as one", () => {
    expect(
      sendControl({
        mode: { kind: "queue" },
        text: "next",
        working: true,
        holding: false,
        away: false,
      })
    ).toMatchObject({ stop: false, disabled: false, label: "Queue a follow-up" });
  });
});
