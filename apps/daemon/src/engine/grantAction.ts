/** The user sees the concrete action before granting session authority. */
import { Command, type SessionId } from "@polaris/protocol";
import type { ReadModel } from "../store/model.ts";
import type { SessionAction } from "./sessionGrantPolicy.ts";

const sessionName = (model: ReadModel, id: SessionId) =>
  model.sessions.get(id)?.session.title || id;

const MAX_PROMPT = 600;

const promptShown = (prompt: string) => prompt.length <= MAX_PROMPT;

const promptPreview = (prompt: string) =>
  promptShown(prompt) ? prompt : `${prompt.slice(0, MAX_PROMPT)}…`;

const grantActionDescription = (model: ReadModel, action: SessionAction): string => {
  const fallback = `${action.rpc}${action.settingKey === undefined ? "" : ` · ${action.settingKey}`}`;

  if (action.command === undefined) return fallback;

  return Command.matchOrElse(
    action.command,
    {
      StartSession: (c) =>
        `Start ${c.harness} in ${model.workspaces.get(c.workspaceId)?.name ?? c.workspaceId} · ${c.permissionMode}\nModel: ${c.model ?? "Harness default"}\n${promptPreview(c.prompt)}`,
      SendTurn: (c) =>
        `Send a turn to ${sessionName(model, c.sessionId)}\n${promptPreview(c.prompt)}`,
      Interrupt: (c) => `Stop the turn in ${sessionName(model, c.sessionId)}`,
      SetModel: (c) =>
        `Set ${sessionName(model, c.sessionId)} to ${c.model ?? "the Harness default model"}`,
      SetPermissionMode: (c) => `Set ${sessionName(model, c.sessionId)} to ${c.permissionMode}`,
    },
    () => fallback
  );
};

/** Whether the description says all the action does, so it may be answered from it alone. */
const describesAll = ({ command }: SessionAction): boolean =>
  command !== undefined &&
  Command.matchOrElse(
    command,
    {
      SendTurn: (c) => promptShown(c.prompt) && c.attachments.length === 0 && c.queue !== true,
      // A forced stop also ends other sessions' Turns.
      Interrupt: (c) => c.force !== true,
      SetModel: (c) => c.effort === null && c.serviceTier == null && c.daybreak === undefined,
      SetPermissionMode: () => true,
    },
    // A new session's placement and effort aren't in its description.
    () => false
  );

interface GrantText {
  readonly detail: string;
  /** Absent where the detail doesn't say all the action does. */
  readonly textExact?: true;
}

/** What a Grant Approval says its action does. */
export const grantText = (model: ReadModel, action: SessionAction): GrantText => {
  // A caller's own detail (a Schedule's) leaves out where it starts, its effort and its end.
  if (action.detail !== undefined) return { detail: action.detail };
  const detail = grantActionDescription(model, action);

  return describesAll(action) ? { detail, textExact: true } : { detail };
};
