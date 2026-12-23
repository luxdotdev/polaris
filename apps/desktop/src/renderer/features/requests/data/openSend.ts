/**
 * "Open send in Requests" (a probe, a `send_request` call): the Send selected in the session's
 * Send Log, its request and response in the panes, as opening it from the log does. A later
 * open for the same session supersedes one still looking.
 */
import type { RequestsSnapshot, SendLookup } from "@polaris/protocol";
import { createLatest } from "@polaris/view-state";
import { NEW_REQUEST_FILE } from "../model/draft.ts";
import { openSend } from "../model/sendLogView.ts";
import { type RequestsSessionKey, sessionString } from "../model/session.ts";
import { setSidebarView } from "../model/store.ts";
import type { RequestsApi } from "./api.ts";

/** The Requests snapshot's first answer, or null when the watch ends without one. */
const firstSnapshot = (api: RequestsApi, at: RequestsSessionKey) =>
  new Promise<RequestsSnapshot | null>((resolve) => {
    let stop: (() => void) | null = null;
    let done = false;

    const finish = (value: RequestsSnapshot | null) => {
      if (done) return;
      done = true;
      resolve(value);
      stop?.();
    };

    stop = api.watch(at, { next: finish, end: () => finish(null) });

    if (done) stop();
  });

/** Names already used in the new-request file, so the opened draft gets its own. */
const takenNames = (snapshot: RequestsSnapshot | null) =>
  new Set(
    (snapshot?.files ?? [])
      .filter((f) => f.path === NEW_REQUEST_FILE)
      .flatMap((f) => f.requests.map((r) => r.name))
  );

const latest = createLatest<string>();

export type OpenedSend = "opened" | "missing" | "superseded";

export const openLoggedSend = async (
  api: RequestsApi,
  at: RequestsSessionKey,
  lookup: SendLookup
): Promise<OpenedSend> => {
  const ticket = latest.begin(sessionString(at));
  const result = await api.getSend(at, lookup);
  const snapshot = result.ok && latest.isCurrent(ticket) ? await firstSnapshot(api, at) : null;

  if (!latest.isCurrent(ticket)) return "superseded";

  if (!result.ok) return "missing";

  openSend(at, result.value, takenNames(snapshot));
  setSidebarView(at, "send-log");

  return "opened";
};
