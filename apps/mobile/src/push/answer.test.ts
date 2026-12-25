import { describe, expect, test } from "bun:test";
import { ApprovalDecision, Command, LinkedDeviceId, RequestId, SessionId } from "@polaris/protocol";
import { Result } from "effect";
import { commandApproval, originApproval } from "../home/fixtures.testing.ts";
import {
  answerTo,
  askedOf,
  browserUnlinkOf,
  DEFAULT_ACTION,
  PUSH_CATEGORIES,
  PushAction,
  routeOf,
} from "./answer.ts";

const approval = {
  polaris: { kind: "needs-you", hostId: "h1", sessionId: "s1", requestId: "r1" },
};

const respond = (
  actionIdentifier: string,
  userInfo: ReadonlyArray<unknown> = [approval],
  category: string | null = "approval",
  body: string | null = "git push"
) => askedOf({ actionIdentifier, category, body, userInfo });

/** What an action sends once its Host says the request is a command. */
const sent = (actionIdentifier: string, category = "approval") => {
  const asked = respond(actionIdentifier, [approval], category);

  return asked && Result.getOrThrow(answerTo(asked, commandApproval("s1", "r1", "git push")));
};

describe("the approval category", () => {
  test("offers Approve, Always here and Deny, Deny destructive, each behind authentication", () => {
    const approvalCategory = PUSH_CATEGORIES.find((category) => category.identifier === "approval");

    expect(
      approvalCategory?.actions.map((a) => [
        a.buttonTitle,
        a.options.isDestructive,
        a.options.isAuthenticationRequired,
        a.options.opensAppToForeground,
      ])
    ).toEqual([
      ["Approve", false, true, false],
      ["Always here", false, true, false],
      ["Deny", true, true, false],
    ]);
  });
});

describe("answers from a notification", () => {
  test.each([
    [PushAction.approve, ApprovalDecision.cases.Allow.make({ remember: false })],
    [PushAction.always, ApprovalDecision.cases.Allow.make({ remember: true })],
    [PushAction.deny, ApprovalDecision.cases.Deny.make({ reason: null })],
  ])("%s answers the request on its Host", (action, decision) => {
    const answer = sent(action);

    expect(answer?.hostId).toBe("h1");
    expect(answer?.dispatch.command).toEqual(
      Command.cases.RespondToApproval.make({
        sessionId: SessionId.make("s1"),
        requestId: RequestId.make("r1"),
        decision,
      })
    );
  });

  test("the same request answered twice is one command", () => {
    expect(sent(PushAction.approve)?.dispatch.commandId).toBe(
      sent(PushAction.deny)?.dispatch.commandId
    );
  });

  test.each([
    ["POST", "reads-and-writes"],
    ["GET", "reads"],
  ] as const)(
    "Approve of a %s names %s and remembers nothing (ENG-1628)",
    (method, originScope) => {
      const asked = respond(PushAction.approve, [approval], "approval-once", `${method} /v1/items`);

      if (asked === null) throw new Error("Approve answers");
      expect(Result.getOrThrow(answerTo(asked, originApproval("s1", "r1", method)))).toMatchObject({
        dispatch: {
          command: {
            decision: ApprovalDecision.cases.Allow.make({ remember: false, originScope }),
          },
        },
      });
    }
  );

  test("Always here on an origin, from an older Daemon's push, is left to the app", () => {
    const asked = respond(PushAction.always, [approval], "approval", "GET /v1/items");

    if (asked === null) throw new Error("Always here asks");
    expect(answerTo(asked, originApproval("s1", "r1", "GET"))).toEqual(Result.fail("in-app"));
  });

  test("the target is found in the push payload when data doesn't carry it", () => {
    expect(respond(PushAction.approve, [{}, { aps: {}, ...approval }])?.hostId).toBe("h1");
  });

  test.each([
    ["a secret's push (category question)", "question"],
    ["a push with no category", null],
  ])("an action on %s never answers it", (_, category) => {
    for (const action of Object.values(PushAction))
      expect(respond(action, [approval], category)).toBeNull();
  });

  test("a tap, a finished Turn or an unopened push answers nothing", () => {
    expect(respond("expo.modules.notifications.actions.DEFAULT")).toBeNull();

    const turnEnded = { polaris: { ...approval.polaris, kind: "turn-ended", requestId: null } };
    expect(respond(PushAction.approve, [turnEnded])).toBeNull();
    // The extension couldn't open it: only the generic alert and the sealed payload.
    expect(respond(PushAction.approve, [{ p: "c2VhbGVk" }])).toBeNull();
  });
});

describe("opening a notification", () => {
  const tap = (polaris: Partial<Record<string, string | null>>, action = DEFAULT_ACTION) =>
    routeOf({
      actionIdentifier: action,
      category: "question",
      body: "Which base?",
      userInfo: [{ polaris: { ...approval.polaris, ...polaris } }],
    });

  test("a notification about a constellation opens the constellation", () => {
    expect(tap({ kind: "notify", requestId: null, constellationId: "c1" })).toEqual({
      screen: "constellation",
      hostId: "h1",
      constellationId: "c1",
    });
  });

  test.each([
    ["an agent's notify", { kind: "notify", requestId: null, constellationId: null }],
    ["a finished Turn", { kind: "turn-ended", requestId: null }],
    ["a secret request", { kind: "needs-you", requestId: "r1" }],
  ])("%s opens its session", (_, polaris) => {
    expect(tap(polaris)).toEqual({ screen: "thread", hostId: "h1", sessionId: "s1" });
  });

  test("an action button opens nothing", () => {
    expect(tap({}, PushAction.approve)).toBeNull();
  });

  test("a Web App push names no session, so a tap opens no thread", () => {
    expect(tap({ kind: "web-app-access", sessionId: "", requestId: null })).toBeNull();
  });

  test("a Schedule's push that names no session opens no thread", () => {
    expect(tap({ kind: "notify", sessionId: "", requestId: null })).toBeNull();
  });
});

test("P9-10: the approval-once category offers and accepts only one-time approval or denial", () => {
  expect(
    PUSH_CATEGORIES.find((c) => c.identifier === "approval-once")?.actions.map((a) => a.identifier)
  ).toEqual([PushAction.approve, PushAction.deny]);
  expect(respond(PushAction.always, [approval], "approval-once")).toBeNull();
  expect(sent(PushAction.approve, "approval-once")?.dispatch.command).toMatchObject({
    decision: ApprovalDecision.cases.Allow.make({ remember: false }),
  });
  expect(sent(PushAction.deny, "approval-once")?.dispatch.command).toMatchObject({
    decision: ApprovalDecision.cases.Deny.make({ reason: null }),
  });
});

describe("a new Web App browser", () => {
  const target = {
    kind: "web-app-access",
    hostId: "mac",
    deviceId: "safari",
    sessionId: "",
    requestId: null,
  };

  const response = {
    actionIdentifier: PushAction.unlink,
    category: "web-app-access",
    body: "Safari signed in",
    userInfo: [{}, { polaris: target }],
  };

  test("Open devices comes forward, Unlink is authenticated and destructive in the background", () => {
    expect(PUSH_CATEGORIES.find((c) => c.identifier === "web-app-access")?.actions).toEqual([
      {
        identifier: PushAction.devices,
        buttonTitle: "Open devices",
        options: {
          isDestructive: false,
          isAuthenticationRequired: true,
          opensAppToForeground: true,
        },
      },
      {
        identifier: PushAction.unlink,
        buttonTitle: "Unlink",
        options: {
          isDestructive: true,
          isAuthenticationRequired: true,
          opensAppToForeground: false,
        },
      },
    ]);
    expect(browserUnlinkOf(response)).toEqual({
      hostId: "mac",
      deviceId: LinkedDeviceId.make("safari"),
    });
    expect(askedOf(response)).toBeNull();
    expect(routeOf(response)).toBeNull();
  });
  test.each([DEFAULT_ACTION, PushAction.devices])(
    "%s opens Devices on the Host and unlinks nothing",
    (actionIdentifier) => {
      const tap = { ...response, actionIdentifier };
      expect(routeOf(tap)).toEqual({ screen: "devices", hostId: "mac" });
      expect(browserUnlinkOf(tap)).toBeNull();
    }
  );
  test("passkeys, unopened notifications, other categories and malformed targets cannot unlink", () => {
    for (const category of [null, "approval", "question"])
      expect(browserUnlinkOf({ ...response, category })).toBeNull();

    for (const patch of [
      { deviceId: undefined },
      { deviceId: "" },
      { deviceId: 123 },
      { kind: "needs-you" },
      { hostId: "" },
      { sessionId: "s" },
      { requestId: "r" },
    ]) {
      const bad = { ...response, userInfo: [{ polaris: { ...target, ...patch } }] };
      expect(browserUnlinkOf(bad)).toBeNull();
      expect(routeOf({ ...bad, actionIdentifier: PushAction.devices })).toBeNull();
    }

    expect(browserUnlinkOf({ ...response, userInfo: [{ p: "sealed" }] })).toBeNull();
  });
});
