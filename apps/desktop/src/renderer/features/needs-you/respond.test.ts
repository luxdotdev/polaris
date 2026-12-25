import { hostApprovalKey } from "../../../shared/approvalKey.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ApprovalRequest, RequestId, SessionId, TurnId } from "@polaris/protocol";
import { Predicate } from "effect";
import { Decisions } from "../../commands.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { clearDecisions, setApprovalScope } from "../data/approval/decide.ts";
import { fixtureDataApproval } from "../data/preview/fixtures.ts";
import { onNeedsYouEvent } from "./bridge.ts";
import { approve, decide, deny } from "./respond.ts";
import { drained } from "../session/drain.testing.ts";

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
});

afterEach(() => {
  standInBridge(null);
  clearDecisions();
});

const sessionId = SessionId.make("s-backfill");

let next = 0;

const data = (): ApprovalRequest =>
  fixtureDataApproval(sessionId, TurnId.make("turn-5"), undefined, { id: `r-respond-${++next}` });

const decisions = () =>
  bridge
    .sent("dispatch")
    .flatMap(({ command }) =>
      Predicate.isTagged(command, "RespondToApproval") ? [command.decision] : []
    );

const actions = { selectSession: () => undefined, showSidebar: () => undefined };

describe("Approve from the inbox, a hover card or a notification (F4)", () => {
  // None of them shows the card's scope, so none remembers it (V-382).
  test.each([false, true])(
    "a Data Source Approval is allowed once, whatever scope its card holds (asked to remember: %p)",
    async (remember) => {
      const request = data();

      setApprovalScope(hostApprovalKey("local", request), "server");
      await approve({ hostKey: "local", sessionId, request }, remember);

      expect(decisions()).toEqual([Decisions.Allow({ remember: false })]);
    }
  );

  test("a notification's Approve finds the request and answers it the same way", async () => {
    const request = data();

    setApprovalScope(hostApprovalKey("local", request), "server");
    onNeedsYouEvent(
      {
        kind: "needs-you",
        action: "approve",
        hostKey: "local",
        sessionId,
        ownerSessionId: sessionId,
        requestId: request.id,
      },
      actions,
      () => [request]
    );

    await drained();
    expect(decisions()).toEqual([Decisions.Allow({ remember: false })]);
  });

  test("a notification for a request already resolved answers nothing", async () => {
    const live = data();

    const approveFrom = (requestId: string) =>
      onNeedsYouEvent(
        {
          kind: "needs-you",
          action: "approve",
          hostKey: "local",
          sessionId,
          ownerSessionId: sessionId,
          requestId,
        },
        actions,
        () => [live]
      );

    approveFrom("r-gone");
    await drained();
    expect(decisions()).toEqual([]);

    // The same event for a request still open does answer.
    approveFrom(live.id);
    await drained();
    expect(decisions()).toHaveLength(1);
  });
});

describe("An answer sent for the user (V-394)", () => {
  test.each([
    [
      "goes, once, to a Host where a revoke wins",
      { revokeWins: true },
      Decisions.Allow({ remember: false }),
    ],
    ["is never sent to a Host where it may not", { revokeWins: false }, null],
  ])("%s, and only it is held back", async (_, forUser, sent) => {
    const request = data();
    const at = { hostKey: "local", sessionId, request };
    const always = Decisions.Allow({ remember: true, dataScope: "target" });

    expect(await decide(at, always, forUser)).toBe(sent !== null);
    expect(decisions()).toEqual(sent === null ? [] : [sent]);

    // Held back, the request is still the user's to approve; answered, it takes no second answer.
    expect(await decide(at, always)).toBe(sent === null);
    expect(decisions()).toEqual([sent ?? always]);
  });
});

describe("Approve away from the card of a request with a hidden part (V-547)", () => {
  const command = (change: Partial<ApprovalRequest>): ApprovalRequest => {
    const { dataSource: _source, ...base } = data();

    return { ...base, kind: "command", title: "Run it", detail: null, textExact: true, ...change };
  };

  test.each<[string, Partial<ApprovalRequest>, boolean]>([
    ["whole", { commandText: "git push" }, true],
    ["with part of it hidden", { commandText: "echo [secret]", textExact: false }, false],
    ["its Harness didn't give", {}, false],
  ])("a command %s: allowed once, or its session opens", async (_, change, allowed) => {
    const request = command(change);
    let opened = 0;

    await approve({ hostKey: "local", sessionId, request }, true, () => opened++);

    expect(decisions()).toEqual(allowed ? [Decisions.Allow({ remember: true })] : []);
    expect(opened).toBe(allowed ? 0 : 1);
  });
});

describe("A Polaris Subagent's Approval answered from its parent's Needs You (ENG-1426)", () => {
  const parent = SessionId.make("s-lead");
  const child = SessionId.make("s-neon");

  const asked = (kind: "command" | "question", id: string, owner = child) =>
    new ApprovalRequest({
      id: RequestId.make(id),
      sessionId: owner,
      turnId: TurnId.make("turn-neon"),
      kind,
      subagentId: null,
      title: kind === "command" ? "bun test" : "Which parser?",
      detail: null,
      options: [],
      openedAt: "2026-12-09T10:00:00.000Z",
    });

  const answeredOn = () =>
    bridge
      .sent("dispatch")
      .flatMap(({ command }) =>
        Predicate.isTagged(command, "RespondToApproval") ? [String(command.sessionId)] : []
      );

  test.each([
    [
      "Approve",
      () => approve({ hostKey: "local", sessionId: parent, request: asked("command", "r-a") }),
    ],
    ["Deny", () => deny({ hostKey: "local", sessionId: parent, request: asked("command", "r-d") })],
  ])("%s goes to the Subagent's own session, not the parent it shows in", async (_label, run) => {
    await run();

    expect(answeredOn()).toEqual([String(child)]);
  });

  test("a notification reply answers only its still-pending owner", async () => {
    const request = asked("question", "r-q");
    const other = asked("question", "r-q", parent);

    const replyWith = async (pending: ReadonlyArray<ApprovalRequest>) => {
      onNeedsYouEvent(
        {
          kind: "needs-you",
          action: "answer",
          hostKey: "local",
          sessionId: parent,
          ownerSessionId: child,
          requestId: request.id,
          text: "the fast one",
        },
        actions,
        () => pending
      );
      await drained();
    };

    await replyWith([other]);
    expect(answeredOn()).toEqual([]);
    await replyWith([other, request]);
    expect(answeredOn()).toEqual([String(child)]);
  });
});
