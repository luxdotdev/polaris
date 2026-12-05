/**
 * "Open as agent session": the card's exchange becomes a normal Agent Session in the file's
 * Workspace. The selected text is staged as an attachment (its source pill), and the prompt
 * carries the selection and any proposal (`inlineSessionPrompt`). No new RPC: `StartSession`.
 */
import {
  DEFAULT_PERMISSION_MODE,
  type InlinePatch,
  inlineSessionPrompt,
  type PermissionMode,
  type SessionId,
} from "@polaris/protocol";
import { Commands, newSessionId, Placement } from "../../../commands.ts";
import { polaris } from "../../bridge.ts";
import { send } from "../../session/dispatch.ts";
import type { SessionSource } from "../model/card.ts";
import { rangeLabel } from "../model/patch.ts";

const lineOf = (text: string, offset: number) => text.slice(0, offset).split("\n").length;

/** "reconnect.ts lines 10–19": the attachment's name. */
export const sourceName = (request: SessionSource): string => {
  const name = request.path.slice(request.path.lastIndexOf("/") + 1);
  const { from, to } = request.selection;

  return `${name} ${rangeLabel(lineOf(request.content, from), lineOf(request.content, to))}`;
};

/** Starts the session; its id once the Daemon has it, or null after a refusal (shown as a toast). */
export const openAsSession = async (
  hostKey: string,
  request: SessionSource,
  patch: InlinePatch | null,
  /** The Worktree holding the file, when it isn't the Workspace's own folder. */
  worktree: string | null
): Promise<SessionId | null> => {
  const sessionId = newSessionId();
  const { from, to } = request.selection;

  const [staged, defaults] = await Promise.all([
    polaris().request("attachments.stage", {
      hostKey,
      sessionId: null,
      workspaceId: request.workspaceId,
      name: sourceName(request),
      mimeType: "text/plain",
      bytes: new TextEncoder().encode(request.content.slice(from, to)),
    }),
    polaris().request("settings.getSessionDefaults", { hostKey }),
  ]);

  const permissionMode: PermissionMode = defaults.ok
    ? (defaults.value[request.harness]?.permissionMode ?? DEFAULT_PERMISSION_MODE)
    : DEFAULT_PERMISSION_MODE;

  const started = await send(
    hostKey,
    Commands.StartSession({
      sessionId,
      workspaceId: request.workspaceId,
      harness: request.harness,
      placement:
        worktree === null ? Placement.InPlace() : Placement.ExistingWorktree({ path: worktree }),
      permissionMode,
      model: request.model,
      effort: request.effort,
      prompt: inlineSessionPrompt(request, patch),
      attachments: staged.ok ? [staged.value.id] : [],
    }),
    "Couldn't start the session"
  );

  return started ? sessionId : null;
};
