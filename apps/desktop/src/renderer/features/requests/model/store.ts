/**
 * Each Agent Session's Requests view, kept while the user moves around: the open Request, unsaved
 * drafts, the environment, the request pane's tab, closed file groups, and the latest send.
 */
import type { Send } from "@polaris/protocol";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { Draft } from "./draft.ts";
import { clearSessionSends, moveSends, sendKey } from "./send.ts";
import { type RequestsSessionKey, sessionString } from "./session.ts";

export type RequestTab = "params" | "headers" | "body" | "auth";

export type SidebarView = "requests" | "send-log";

/** Fallback slot for preview scenes that set a Send before a Request is opened. */
const ANY_REQUEST = "*";

export interface RequestsView {
  /** A saved Request's `refString`, or a `new:` key for one not in a file yet. */
  readonly open: string | null;
  /** Edited Requests by key; a saved Request without one shows the file's. */
  readonly drafts: Readonly<Record<string, Draft>>;
  /** Null until picked: the snapshot's first environment then. */
  readonly environment: string | null;
  readonly tab: RequestTab;
  readonly sidebar: SidebarView;
  /** File groups the user closed. */
  readonly closed: Readonly<Record<string, true>>;
  /** Sends picked from the send log (or seeded by previews), keyed by the Request's `sendKey`. */
  readonly picked: Readonly<Record<string, Send>>;
}

const EMPTY: RequestsView = {
  open: null,
  drafts: {},
  environment: null,
  tab: "body",
  sidebar: "requests",
  closed: {},
  picked: {},
};

const store = createStore<Readonly<Record<string, RequestsView>>>(() => ({}));

const read = (at: RequestsSessionKey) => store.getState()[sessionString(at)] ?? EMPTY;

const update = (at: RequestsSessionKey, change: (view: RequestsView) => Partial<RequestsView>) =>
  store.setState((s) => {
    const key = sessionString(at);
    const view = s[key] ?? EMPTY;

    return { ...s, [key]: { ...view, ...change(view) } };
  });

export const requestsView = read;

/** Forgets the session's view: its drafts, open Request, picked Sends and in-flight sends. */
export const clearRequestsView = (at: RequestsSessionKey) => {
  clearSessionSends(at);
  store.setState((s) => {
    const { [sessionString(at)]: _gone, ...rest } = s;

    return rest;
  }, true);
};

export const useRequestsView = (at: RequestsSessionKey): RequestsView =>
  useStore(store, (s) => s[sessionString(at)] ?? EMPTY);

export const openRequest = (at: RequestsSessionKey, key: string | null) =>
  update(at, () => ({ open: key }));

export const setDraft = (at: RequestsSessionKey, key: string, draft: Draft) =>
  update(at, (view) => ({ drafts: { ...view.drafts, [key]: draft } }));

/**
 * Forgets a draft; `moveTo` reopens what was open under the key it was saved as, and its sends
 * (in flight, answered or picked) move with it.
 */
export const dropDraft = (at: RequestsSessionKey, key: string, moveTo?: string) => {
  if (moveTo !== undefined) moveSends(at, key, moveTo);
  update(at, (view) => {
    const { [key]: _gone, ...drafts } = view.drafts;

    return { drafts, open: view.open === key && moveTo !== undefined ? moveTo : view.open };
  });
};

let next = 0;

/** Opens a Request that isn't in a file yet; its key is new each time. */
export const openNewDraft = (at: RequestsSessionKey, draft: Draft) => {
  const key = `new:${++next}`;

  update(at, (view) => ({ drafts: { ...view.drafts, [key]: draft }, open: key }));

  return key;
};

export const setEnvironment = (at: RequestsSessionKey, environment: string) =>
  update(at, () => ({ environment }));

export const setRequestTab = (at: RequestsSessionKey, tab: RequestTab) =>
  update(at, () => ({ tab }));

export const setSidebarView = (at: RequestsSessionKey, sidebar: SidebarView) =>
  update(at, () => ({ sidebar }));

export const toggleFile = (at: RequestsSessionKey, path: string) =>
  update(at, (view) => {
    const { [path]: wasClosed, ...rest } = view.closed;

    return { closed: wasClosed === true ? rest : { ...rest, [path]: true } };
  });

/** The Send picked for a `sendKey` slot, else the fallback seeded before a Request was open. */
export const pickedSend = (at: RequestsSessionKey, slot: string): Send | null => {
  const view = read(at);

  return view.picked[slot] ?? view.picked[ANY_REQUEST] ?? null;
};

export const setPickedSend = (at: RequestsSessionKey, requestKey: string, latest: Send) =>
  update(at, (view) => ({ picked: { ...view.picked, [sendKey(at, requestKey)]: latest } }));

export const clearPickedSend = (at: RequestsSessionKey, slot: string) =>
  update(at, (view) => {
    if (view.picked[slot] === undefined && view.picked[ANY_REQUEST] === undefined) return {};
    const { [slot]: _gone, [ANY_REQUEST]: _any, ...picked } = view.picked;

    return { picked };
  });

/** Seeds a Send for the currently open Request (used by previews and the send log). */
export const setLatestSend = (at: RequestsSessionKey, latest: Send, requestKey?: string) =>
  update(at, (view) => {
    const key = requestKey ?? view.open;

    return { picked: { ...view.picked, [key === null ? ANY_REQUEST : sendKey(at, key)]: latest } };
  });
