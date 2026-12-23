/**
 * Notification categories and answers from them. An approval push offers Approve, Always here
 * and Deny behind Face ID; the answer is a RespondToApproval on the Host the push came from.
 */
import {
  ApprovalDecision,
  Command,
  CommandId,
  LinkedDeviceId,
  RequestId,
  SessionId,
} from "@polaris/protocol";
import { Option, Schema } from "effect";
import type { Route } from "../navigation/route.ts";

export const PushAction = {
  approve: "polaris.approve",
  always: "polaris.always-here",
  deny: "polaris.deny",
  devices: "polaris.devices",
  unlink: "polaris.unlink-browser",
} as const;

interface CategoryAction {
  readonly identifier: string;
  readonly buttonTitle: string;
  readonly options: {
    readonly isDestructive: boolean;
    readonly isAuthenticationRequired: boolean;
    readonly opensAppToForeground: boolean;
  };
}

/** Answered without opening the app, and only after Face ID or the passcode. */
const action = (
  identifier: string,
  buttonTitle: string,
  isDestructive = false
): CategoryAction => ({
  identifier,
  buttonTitle,
  options: { isDestructive, isAuthenticationRequired: true, opensAppToForeground: false },
});

/** The categories the Notification Service Extension sets (PushMessage's `category`). */
export const PUSH_CATEGORIES: ReadonlyArray<{
  readonly identifier: string;
  readonly actions: ReadonlyArray<CategoryAction>;
}> = [
  {
    identifier: "approval",
    actions: [
      action(PushAction.approve, "Approve"),
      action(PushAction.always, "Always here"),
      action(PushAction.deny, "Deny", true),
    ],
  },
  {
    identifier: "approval-once",
    actions: [action(PushAction.approve, "Approve"), action(PushAction.deny, "Deny", true)],
  },
  {
    identifier: "web-app-access",
    actions: [
      {
        identifier: PushAction.devices,
        buttonTitle: "Open devices",
        options: {
          isAuthenticationRequired: true,
          isDestructive: false,
          opensAppToForeground: true,
        },
      },
      action(PushAction.unlink, "Unlink", true),
    ],
  },
  // A question needs its choices, so it opens the app.
  { identifier: "question", actions: [] },
];

export const decisionOf = (actionId: string): ApprovalDecision | null => {
  switch (actionId) {
    case PushAction.approve:
      return ApprovalDecision.cases.Allow.make({ remember: false });
    case PushAction.always:
      return ApprovalDecision.cases.Allow.make({ remember: true });
    case PushAction.deny:
      return ApprovalDecision.cases.Deny.make({ reason: null });
    default:
      return null;
  }
};

/** What the extension put in the notification's userInfo under `polaris`. */
const PushTarget = Schema.Struct({
  polaris: Schema.Struct({
    /** `web-app-access`: a new Web App browser or passkey on the Host's Account; no session. */
    kind: Schema.Literals(["needs-you", "turn-ended", "notify", "web-app-access"]),
    hostId: Schema.String,
    sessionId: SessionId,
    requestId: Schema.NullOr(RequestId),
    /** A `notify` about a Constellation: a tap opens it. */
    constellationId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
});

const decodeTarget = Schema.decodeUnknownOption(PushTarget);

export interface PushResponse {
  readonly actionIdentifier: string;
  /** The category the extension set, checked again for each action. */
  readonly category: string | null;
  /** The notification's userInfo, as expo-notifications reports it (data, or the push payload). */
  readonly userInfo: ReadonlyArray<unknown>;
}

export interface Answer {
  readonly hostId: string;
  readonly dispatch: { readonly commandId: CommandId; readonly command: Command };
}

/** A notification and the Live Activity share one command id for the same owned request. */
export const approvalAnswer = (
  hostId: string,
  sessionId: SessionId,
  requestId: RequestId,
  decision: ApprovalDecision
): Answer => ({
  hostId,
  dispatch: {
    commandId: CommandId.make(`push-answer:${JSON.stringify([hostId, sessionId, requestId])}`),
    command: Command.cases.RespondToApproval.make({ sessionId, requestId, decision }),
  },
});

const targetOf = (response: PushResponse) =>
  Option.firstSomeOf(response.userInfo.map((info) => decodeTarget(info)));

/** What tapping the notification itself opens (iOS's default action). */
export const DEFAULT_ACTION = "expo.modules.notifications.actions.DEFAULT";

const decodeBrowser = Schema.decodeUnknownOption(
  Schema.Struct({
    polaris: Schema.Struct({
      kind: Schema.Literal("web-app-access"),
      hostId: Schema.NonEmptyString,
      sessionId: Schema.Literal(""),
      requestId: Schema.optionalKey(Schema.Null),
      deviceId: LinkedDeviceId.check(Schema.isMinLength(1)),
    }),
  })
);

export interface BrowserUnlink {
  readonly hostId: string;
  readonly deviceId: LinkedDeviceId;
}

const browserOf = (response: PushResponse): BrowserUnlink | null => {
  if (response.category !== "web-app-access") return null;
  const target = Option.firstSomeOf(response.userInfo.map((info) => decodeBrowser(info)));

  if (Option.isNone(target)) return null;
  const { hostId, deviceId } = target.value.polaris;

  return { hostId, deviceId };
};

export const browserUnlinkOf = (response: PushResponse) =>
  response.actionIdentifier === PushAction.unlink ? browserOf(response) : null;

/** A browser notification opens Devices; a passkey change has no device to show. */
export const routeOf = (response: PushResponse): Route | null => {
  if (
    response.actionIdentifier === PushAction.devices ||
    response.actionIdentifier === DEFAULT_ACTION
  ) {
    const browser = browserOf(response);

    if (browser !== null) return { screen: "devices", hostId: browser.hostId };
  }

  if (response.actionIdentifier !== DEFAULT_ACTION) return null;
  const target = targetOf(response);

  if (Option.isNone(target)) return null;
  const { kind, hostId, sessionId, constellationId } = target.value.polaris;

  // Older Web App pushes and passkey changes name no session.
  if (kind === "web-app-access") return null;

  if (constellationId !== undefined && constellationId !== null)
    return { screen: "constellation", hostId, constellationId };

  // A Schedule that starts sessions has none to open when it is skipped, refused or paused.
  return sessionId === "" ? null : { screen: "thread", hostId, sessionId };
};

/** The answer an action asks for, or null for a tap or a push that isn't an approval. */
export const answerOf = (response: PushResponse): Answer | null => {
  const decision = decisionOf(response.actionIdentifier);

  if (
    decision === null ||
    (response.category !== "approval" && response.category !== "approval-once")
  )
    return null;

  if (response.category === "approval-once" && response.actionIdentifier === PushAction.always)
    return null;

  const target = targetOf(response);

  if (Option.isNone(target) || target.value.polaris.requestId === null) return null;
  const { hostId, sessionId, requestId } = target.value.polaris;

  return approvalAnswer(hostId, sessionId, requestId, decision);
};
