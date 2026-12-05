/**
 * "Open send in Requests": the probe's own Send selected in the session's Send Log, its request
 * and response in the panes, as opening it from the log does. Null when the Send isn't found.
 */
import { type RequestsSnapshot, type Send, SendLookup } from "@polaris/protocol";
import {
  NEW_REQUEST_FILE,
  openSend,
  type RequestsApi,
  type RequestsSessionKey,
  setSidebarView,
} from "../../requests/index.ts";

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

export const openProbeSend = async (
  api: RequestsApi,
  at: RequestsSessionKey,
  sendId: string
): Promise<Send | null> => {
  const result = await api.getSend(at, SendLookup.cases.ById.make({ id: sendId }));

  if (!result.ok) return null;
  const snapshot = await firstSnapshot(api, at);

  openSend(at, result.value, takenNames(snapshot));
  setSidebarView(at, "send-log");

  return result.value;
};
