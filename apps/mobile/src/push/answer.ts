/**
 * Notification categories and answers from them. An approval push offers Approve, Always here
 * and Deny behind Face ID; the answer is a RespondToApproval on the Host the push came from.
 */
import {
  ApprovalDecision,
  type ApprovalRequest,
  Command,
  CommandId,
  LinkedDeviceId,
  plainAlwaysAllowed,
  RequestId,
  SessionId,
} from "@polaris/protocol";
import { Option, Schema } from "effect";
import { decisionOf } from "../home/model/respond.ts";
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

type PushReply = "approve" | "always" | "deny";

const replyOf = (actionId: string): PushReply | null => {
  switch (actionId) {
    case PushAction.approve:
      return "approve";
    case PushAction.always:
      return "always";
    case PushAction.deny:
      return "deny";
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

/** What an approval push's button asks for. The push doesn't say what the request needs allowed. */
export interface AskedAnswer {
  readonly hostId: string;
  readonly sessionId: SessionId;
  readonly requestId: RequestId;
  readonly reply: PushReply;
}

/** The key of one request's answer, however it is answered. */
export const askedKey = ({
  hostId,
  sessionId,
  requestId,
}: Pick<AskedAnswer, "hostId" | "sessionId" | "requestId">) =>
  `push-answer:${JSON.stringify([hostId, sessionId, requestId])}`;

/** A notification and the Live Activity share one command id for the same owned request. */
export const approvalAnswer = (
  hostId: string,
  sessionId: SessionId,
  requestId: RequestId,
  decision: ApprovalDecision
): Answer => ({
  hostId,
  dispatch: {
    commandId: CommandId.make(askedKey({ hostId, sessionId, requestId })),
    command: Command.cases.RespondToApproval.make({ sessionId, requestId, decision }),
  },
});

/** A Deny allows nothing, so it needs nothing of the request. */
export const denial = ({ hostId, sessionId, requestId }: AskedAnswer): Answer =>
  approvalAnswer(hostId, sessionId, requestId, ApprovalDecision.cases.Deny.make({ reason: null }));

/**
 * `asked` as an answer to `request`, read from its Host: Approve names what that request asks and
 * no more. Null for an Always that a plain button can't give; that one is answered in the app.
 */
export const answerTo = (
  { hostId, sessionId, requestId, reply }: AskedAnswer,
  request: ApprovalRequest
): Answer | null =>
  reply === "always" && !plainAlwaysAllowed(request)
    ? null
    : approvalAnswer(hostId, sessionId, requestId, decisionOf(request, { kind: reply }));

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
export const askedOf = (response: PushResponse): AskedAnswer | null => {
  const reply = replyOf(response.actionIdentifier);

  if (reply === null || (response.category !== "approval" && response.category !== "approval-once"))
    return null;

  if (response.category === "approval-once" && response.actionIdentifier === PushAction.always)
    return null;

  const target = targetOf(response);

  if (Option.isNone(target) || target.value.polaris.requestId === null) return null;
  const { hostId, sessionId, requestId } = target.value.polaris;

  return { hostId, sessionId, requestId, reply };
};
