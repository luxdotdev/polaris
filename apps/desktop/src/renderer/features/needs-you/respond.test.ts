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
import { approve, deny } from "./respond.ts";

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
  test.each([false, true])(
    "a Data Source Approval sends its card's scope, remembered (asked to remember: %p)",
    async (remember) => {
      const request = data();

      setApprovalScope(hostApprovalKey("local", request), "server");
      await approve({ hostKey: "local", sessionId, request }, remember);

      expect(decisions()).toEqual([Decisions.Allow({ remember: true, dataScope: "server" })]);
    }
  );

  test("its default is this database, as the card's is", async () => {
    await approve({ hostKey: "local", sessionId, request: data() });

    expect(decisions()).toEqual([Decisions.Allow({ remember: true, dataScope: "target" })]);
  });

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

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(decisions()).toEqual([Decisions.Allow({ remember: true, dataScope: "server" })]);
  });

  test("a notification for a request already resolved answers nothing", async () => {
    onNeedsYouEvent(
      {
        kind: "needs-you",
        action: "approve",
        hostKey: "local",
        sessionId,
        ownerSessionId: sessionId,
        requestId: "r-gone",
      },
      actions,
      () => undefined
    );

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(decisions()).toEqual([]);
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

  test.each([true, false])(
    "a notification reply answers only its still-pending owner (%p)",
    async (live) => {
      const request = asked("question", "r-q");
      const other = asked("question", "r-q", parent);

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
        () => (live ? [other, request] : [other])
      );

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(answeredOn()).toEqual(live ? [String(child)] : []);
    }
  );
});
