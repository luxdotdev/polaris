/**
 * Needs You and the main process: publish the inbox summary (menu bar star, Dock badge,
 * notifications), and act on what the star and notifications send back.
 */
import type { ApprovalRequest, SessionId } from "@polaris/protocol";
import type { AppEvent } from "../../../shared/api.ts";
import type { NeedsYouSummary } from "../../../shared/needsYou.ts";
import type { ShellActions } from "../../routes/navigation.ts";
import { polaris } from "../bridge.ts";
import { showLeadTab } from "../constellation/leadTab.ts";
import { answer, approve, deny } from "./respond.ts";
import { openScheduleById } from "../schedule/data/editing.ts";

let last = "";

/** Sends the summary when it changed; the main process diffs requests itself. */
export const publishSummary = (summary: NeedsYouSummary) => {
  const text = JSON.stringify(summary);

  if (text === last) return;
  last = text;
  void polaris().request("needsYou.publish", summary);
};

/** The request still pending in the Host's read model; undefined once it's resolved. */
type PendingRequests = (
  hostKey: string,
  sessionId: SessionId
) => ReadonlyArray<ApprovalRequest> | undefined;

/** An app event from the star or a notification. */
export const onNeedsYouEvent = (
  event: Extract<AppEvent, { kind: "needs-you" }>,
  actions: Pick<ShellActions, "selectSession" | "showSidebar"> &
    Partial<Pick<ShellActions, "openSchedules">>,
  pending: PendingRequests
) => {
  if (event.action === "open-schedule") {
    const { openSchedules } = actions;

    if (openSchedules !== undefined) openScheduleById({ openSchedules }, event);

    return;
  }

  // SAFETY: the main process echoes session ids the renderer published.
  const sessionId = event.sessionId as SessionId;
  const target = { hostKey: event.hostKey, sessionId };

  if (event.action === "open") {
    actions.selectSession(target);

    return;
  }

  if (event.action === "open-constellation") {
    actions.selectSession(target);
    showLeadTab(event.hostKey, sessionId, "constellation");

    return;
  }

  // Approve sends what the request's card would, and every answer goes to its own session.
  const request = pending(event.hostKey, sessionId)?.find(
    (r) => r.sessionId === event.ownerSessionId && r.id === event.requestId
  );

  if (request === undefined) return;

  if (event.action === "answer") {
    void answer({ ...target, sessionId: request.sessionId, requestId: request.id }, event.text);

    return;
  }

  if (event.action === "approve")
    void approve({ ...target, request }, false, () => actions.selectSession(target));
  else void deny({ ...target, request }, () => actions.selectSession(target));
};
