/**
 * In-flight and last Send per Request, kept outside components in `@polaris/view-state`'s keyed
 * action store so a second ⌘↵ or click is ignored while pending, a send survives remount, and one
 * Request's answer never lands on another (ADR 0145, 08-1).
 */
import type { Send } from "@polaris/protocol";
import { type ActionSnapshot, createActionStore, type Outcome } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import type { IpcError } from "../../../../shared/api.ts";
import { refString } from "./draft.ts";
import { type RequestsSessionKey, sessionString } from "./session.ts";

export const sends = createActionStore<Send, IpcError>({
  defect: (cause) => ({ code: "Unknown", message: String(cause) }),
});

const rawKey = (at: RequestsSessionKey, requestKey: string) =>
  `${sessionString(at)}\u0000${requestKey}`;

/** Request keys re-keyed by a save or rename, to the slot their send state lives in. */
const moved = new Map<string, string>();

let retired = 0;

/** The action-store slot for a Request's sends; it follows the Request through saves and renames. */
export const sendKey = (at: RequestsSessionKey, requestKey: string) => {
  const raw = rawKey(at, requestKey);

  return moved.get(raw) ?? raw;
};

/** Moves a Request's send state (in flight or answered) from `from` to `to`; `from` starts fresh. */
export const moveSends = (at: RequestsSessionKey, from: string, to: string) => {
  if (from === to) return;
  const slot = sendKey(at, from);
  const fromRaw = rawKey(at, from);

  moved.set(rawKey(at, to), slot);
  moved.set(fromRaw, `${fromRaw}\u0000moved:${++retired}`);
};

/** Key for resending a Send when no open Request key is supplied (standalone SendPane). */
export const keyForSend = (send: Send, openKey: string | null) =>
  openKey ?? (send.requestRef === null ? `send:${send.id}` : refString(send.requestRef));

export const runSend = (
  at: RequestsSessionKey,
  requestKey: string,
  task: () => Promise<Outcome<Send, IpcError>>
) => sends.run(sendKey(at, requestKey), task);

export const sendSnapshot = (
  at: RequestsSessionKey,
  requestKey: string
): ActionSnapshot<Send, IpcError> => sends.get(sendKey(at, requestKey));

export const useSendSnapshot = (
  at: RequestsSessionKey,
  requestKey: string | null
): ActionSnapshot<Send, IpcError> | null => {
  const key = requestKey === null ? null : sendKey(at, requestKey);

  return useSyncExternalStore(sends.subscribe, () => (key === null ? null : sends.get(key)));
};

/** Drops every Request's send state for a closed or reset Agent Session. */
export const clearSessionSends = (at: RequestsSessionKey) => {
  const prefix = `${sessionString(at)}\u0000`;

  sends.forgetWhere((key) => key.startsWith(prefix));

  for (const key of moved.keys()) if (key.startsWith(prefix)) moved.delete(key);
};
