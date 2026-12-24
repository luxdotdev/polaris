/**
 * Which native notifications to show and close for a Needs You summary: one per session
 * (the newest request replaces the last), never twice for a request, and none for the
 * session the focused window shows. Pure, so it is unit-tested.
 */
import { hostApprovalKey } from "../../shared/approvalKey.ts";
import type { NeedsYouRequest, NeedsYouSession, NeedsYouSummary } from "../../shared/needsYou.ts";

export interface NotificationState {
  /** Every live request already notified (or suppressed); pruned as requests resolve. */
  readonly notified: ReadonlySet<string>;
  /** Session key → the request ids its notification covers. */
  readonly shown: ReadonlyMap<string, ReadonlyArray<string>>;
}

export const emptyNotificationState: NotificationState = { notified: new Set(), shown: new Map() };

export interface NotificationContent {
  readonly key: string;
  readonly session: NeedsYouSession;
  /** The newest request, which the notification is about. */
  readonly request: NeedsYouRequest;
  readonly title: string;
  readonly subtitle: string;
  readonly body: string;
  /** Approve / Deny buttons: a single pending approval whose whole text the notification shows. */
  readonly actions: boolean;
  /** An inline reply: a single pending question. */
  readonly reply: boolean;
}

export interface NotificationPlan {
  readonly show: ReadonlyArray<NotificationContent>;
  readonly close: ReadonlyArray<string>;
  readonly state: NotificationState;
}

export interface PlanInput {
  readonly state: NotificationState;
  readonly summary: NeedsYouSummary;
  readonly windowFocused: boolean;
}

export const notificationKey = (hostKey: string, sessionId: string) =>
  `${hostKey}\u0000${sessionId}`;

/** A Secret Request shows its label alone: never its reason, and no quick action (ADR 0089). */
const bodyOf = (request: NeedsYouRequest) =>
  // The command alone is what was checked to be whole; the agent's own title could reword it.
  request.kind === "command" && request.whole === true && request.detail !== null
    ? request.detail
    : withTitle(request);

const withTitle = (request: NeedsYouRequest) =>
  request.kind === "secret" || request.detail === null || request.detail === request.title
    ? request.title
    : `${request.title}\n${request.detail}`;

const titleOf = (harness: string, request: NeedsYouRequest) =>
  request.kind === "secret" ? `${harness} is asking for a secret` : `${harness} needs you`;

const contentOf = (key: string, session: NeedsYouSession): NotificationContent | null => {
  const request = session.requests.at(-1);

  if (request === undefined) return null;
  const single = session.requests.length === 1;
  const waiting = single ? "" : ` · ${session.requests.length} waiting`;

  return {
    key,
    session,
    request,
    title: `${titleOf(session.harness, request)}${waiting}`,
    subtitle: `${session.title} · ${session.hostLabel}`,
    body: bodyOf(request),
    actions: single && request.whole === true,
    reply: single && request.kind === "question",
  };
};

const requestKeys = (session: NeedsYouSession) =>
  session.requests.map((r) =>
    hostApprovalKey(session.hostKey, { sessionId: r.ownerSessionId, id: r.requestId })
  );

export const planNotifications = ({
  state,
  summary,
  windowFocused,
}: PlanInput): NotificationPlan => {
  const live = new Set(summary.sessions.flatMap(requestKeys));
  const notified = new Set([...state.notified].filter((id) => live.has(id)));
  const shown = new Map(state.shown);
  const show: Array<NotificationContent> = [];
  const close: Array<string> = [];

  for (const session of summary.sessions) {
    const key = notificationKey(session.hostKey, session.sessionId);
    const requests = requestKeys(session);
    const fresh = requests.filter((id) => !notified.has(id));

    for (const id of fresh) notified.add(id);

    const focused =
      windowFocused &&
      summary.focused?.hostKey === session.hostKey &&
      summary.focused.sessionId === session.sessionId;

    if (focused && shown.has(key)) {
      close.push(key);
      shown.delete(key);
    }

    if (fresh.length === 0 || focused) continue;
    const content = contentOf(key, session);

    if (content === null) continue;
    show.push(content);
    shown.set(key, requests);
  }

  for (const [key, ids] of shown) {
    if (ids.some((id) => live.has(id))) continue;
    close.push(key);
    shown.delete(key);
  }

  return { show, close, state: { notified, shown } };
};
