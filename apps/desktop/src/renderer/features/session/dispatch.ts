/**
 * Sending commands from the session view. A refusal comes back with the
 * Daemon's reason ("interrupt the Turn in flight before archiving"), which is
 * what the user reads; it's shown as a Polaris toast unless the caller shows it.
 */
import type {
  Command,
  CommandId,
  Sequence,
  SessionId,
  SteerRecall,
  SubagentId,
} from "@polaris/protocol";
import { PixelFailedIcon, showToast } from "@polaris/ui";
import { createElement } from "react";
import type { IpcError } from "../../../shared/api.ts";
import { Commands, newCommandId } from "../../commands.ts";
import { hostTextOf } from "../../store/hostKinds.ts";
import { polaris } from "../bridge.ts";
import { modelRefusal } from "../harness/sendGate.ts";
import { actionTraces, selfTraces } from "../selfTraces/index.ts";
import { userAccess } from "../userAccess/store.ts";
import { notGrantedText } from "./deviceGrants.ts";
import { BACKGROUND_FAILED_TITLE } from "./model/backgroundFailures.ts";

export type Sent =
  /**
   * `recall`: a `RecallSteer`'s answer, absent for other commands or when it's gone. `sequence`:
   * the last event the command recorded, null when it recorded none.
   */
  | { readonly ok: true; readonly recall?: SteerRecall; readonly sequence?: Sequence | null }
  | { readonly ok: false; readonly error: IpcError };

/**
 * While Self-Traces are on, a command (a Turn from the composer) has a Span, in its action's Trace.
 * A command carrying a Model the account can't run is refused here, unsent (`harness/sendGate.ts`).
 */
export const dispatch = async (
  hostKey: string,
  command: Command,
  commandId: CommandId = newCommandId()
): Promise<Sent> => {
  const checking = modelRefusal(hostKey, command);
  const denied = checking === null ? null : await checking;

  if (denied !== null) return { ok: false, error: { code: "ModelAccessDenied", message: denied } };
  const action = actionTraces.adopt();

  const span = selfTraces()?.start(
    `dispatch ${command._tag}`,
    { "polaris.command": command._tag },
    action?.trace
  );

  const result = await polaris().request(
    "dispatch",
    { hostKey, commandId, command },
    span === null || span === undefined ? undefined : { trace: span.trace }
  );

  span?.end(result.ok ? undefined : result.error.message);
  action?.settle();

  if (!result.ok) return { ok: false, error: result.error };

  const recall = result.value?.recall;
  const sequence = result.value?.sequence;
  const sent = sequence === undefined ? { ok: true as const } : { ok: true as const, sequence };

  return recall === undefined ? sent : { ...sent, recall };
};

/** The user gate's refusal (ADR 0114): whether this desktop app is waiting, and who allows it. */
const userAccessText = (error: IpcError, hostKey: string | undefined): string => {
  const host = hostTextOf(hostKey);
  const what = error.message.startsWith("dispatch:RespondToApproval") ? "approve" : "do this";
  const state = hostKey === undefined ? undefined : userAccess.getState()[hostKey];

  if (state?.standing === "waiting")
    return `This desktop app can't ${what} on ${host} yet. Allow it from a desktop app that already uses ${host}; both show the code ${state.code ?? ""}.`;

  if (state !== undefined)
    return `This desktop app isn't allowed to ${what} on ${host}. Reconnect to ${host} to ask again.`;

  // A 0.9.0 or 0.9.1 daemon, which enrols one desktop app and has no way to allow another.
  return `This desktop app can't ${what} on ${host} yet: another one holds user access. To move it here, delete ~/.polaris/user-access.json on ${host} and reconnect.`;
};

/** The Daemon's reason, first letter up: "Interrupt the Turn in flight before archiving". */
export const refusalText = (error: IpcError, hostKey?: string): string => {
  if (error.code === "UserAccessRequired") return userAccessText(error, hostKey);

  // The Share gate's refusals on someone else's Host name an RPC; say what it means instead.
  if (error.code === "NotShared")
    return "Only the owner can do this. It's outside what was shared with you.";

  if (error.code === "NotGranted") return notGrantedText();
  const text = error.message.replace(/^CommandRejected:\s*/, "").trim();

  // Someone else answered first (a Teammate or another of your devices): no request id.
  if (/^request \S+ is already resolved$/.test(text)) return "This request was already answered.";

  return text === "" ? error.code : text.charAt(0).toUpperCase() + text.slice(1);
};

/** A failure toast: "Couldn't archive" over what went wrong. */
export const showFailure = (title: string, message: string) =>
  showToast({
    source: "starlight",
    icon: createElement(PixelFailedIcon, { size: 16 }),
    title,
    message,
  });

export const showRefusal = (title: string, error: IpcError, hostKey?: string) =>
  showFailure(title, refusalText(error, hostKey));

/** Dispatch, and toast the refusal under `title` ("Couldn't archive"). */
export const send = async (hostKey: string, command: Command, title: string) => {
  const sent = await dispatch(hostKey, command);

  if (!sent.ok) showRefusal(title, sent.error, hostKey);

  return sent.ok;
};

/** Stop one working Subagent; its Turn goes on. */
export const stopSubagent = (hostKey: string, sessionId: SessionId, subagentId: SubagentId) =>
  send(hostKey, Commands.StopSubagent({ sessionId, subagentId }), "Couldn't stop the subagent");

/** Move a running command (every one when `itemId` is null) into the background, as Ctrl-B does. */
export const runInBackground = (hostKey: string, sessionId: SessionId, itemId: string | null) =>
  send(hostKey, Commands.BackgroundCommand({ sessionId, itemId }), BACKGROUND_FAILED_TITLE);
