/**
 * What this Client may dispatch (ENG-1705): the Desktop App anything its Host offers; the Web App,
 * a Linked Device, only what `decideDeviceAccess` admits for a browser. Controls ask here first.
 */
import {
  type Command,
  DEVICE_COMMANDS,
  decideDeviceAccess,
  isDevicePlacement,
  type SessionId,
  type SessionPlacement,
} from "@polaris/protocol";
import { Commands } from "../../commands.ts";
import { hasClientCapability } from "../bridge.ts";

const asDevice = () => !hasClientCapability("localHostRpcs");

/** A Linked Device's refusal (`NotGranted`), as the Web App says it: no Share is involved. */
export const WEB_APP_REFUSAL = "The Web App can't do this. Use the Desktop App instead.";

/** A Share role's refusal on someone else's Host (`NotGranted`, needing the turn Grant). */
export const SHARE_ROLE_REFUSAL = "Your role in this share doesn't allow this.";

/** What a `NotGranted` from `dispatch` means on this Client. */
export const notGrantedText = (): string => (asDevice() ? WEB_APP_REFUSAL : SHARE_ROLE_REFUSAL);

/** Whether this Client may send `command`, payload included. */
export const mayDispatch = (command: Command): boolean =>
  !asDevice() || decideDeviceAccess("dispatch", command._tag, command, null, "web-app") === null;

/** Whether this Client may send some `tag` at all; a payload check still decides each one. */
export const mayDispatchKind = (tag: Command["_tag"]): boolean =>
  !asDevice() || DEVICE_COMMANDS[tag] !== "local";

/** Whether a new session may start there: a Linked Device only in place or from HEAD. */
export const mayPlace = (placement: SessionPlacement): boolean =>
  !asDevice() || isDevicePlacement(placement);

// SAFETY: SessionId is a branded string; the probe is only checked, never sent.
const PROBE = "" as SessionId;

/** Whether an Archive may delete the merged branch; a Linked Device's never does (ENG-491). */
export const mayDeleteMergedBranch = (): boolean =>
  mayDispatch(Commands.ArchiveSession({ sessionId: PROBE, deleteMergedBranch: true }));
