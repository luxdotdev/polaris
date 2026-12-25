/** The user sees the concrete action before granting session authority. */
import { Command, type SessionId, SessionPlacement } from "@polaris/protocol";
import type { ReadModel } from "../store/model.ts";
import type { SessionAction } from "./sessionGrantPolicy.ts";

/** Stands where `oneLine` took a character out, so text holding one isn't exact. */
const REPLACED = "\uFFFD";

/** A name or path an agent may have chosen, on one line: a break in it can't pass for another line. */
export const oneLine = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, REPLACED);

const sessionName = (model: ReadModel, id: SessionId) =>
  oneLine(model.sessions.get(id)?.session.title || id);

const MAX_PROMPT = 600;

const promptShown = (prompt: string) => prompt.length <= MAX_PROMPT;

const promptPreview = (prompt: string) =>
  promptShown(prompt) ? prompt : `${prompt.slice(0, MAX_PROMPT)}…`;

const placed = SessionPlacement.match({
  InPlace: () => [],
  NewWorktree: ({ branch, baseRef }) => [
    oneLine(`In a new worktree: ${branch}${baseRef === null ? "" : ` from ${baseRef}`}`),
  ],
  ExistingWorktree: ({ path }) => [oneLine(`In ${path}`)],
  ReviewCheckout: ({ checkoutId }) => [`In review checkout ${checkoutId}`],
});

/** What was chosen besides the model; a default isn't named. */
const chosen = ({
  effort,
  serviceTier,
  daybreak,
}: Pick<typeof Command.cases.SetModel.Type, "effort" | "serviceTier" | "daybreak">) => [
  ...(effort === null ? [] : [oneLine(`Effort: ${effort}`)]),
  ...(serviceTier == null ? [] : [`Service tier: ${serviceTier}`]),
  ...(daybreak === undefined ? [] : [`Daybreak: ${daybreak ? "on" : "off"}`]),
];

const lines = (...parts: ReadonlyArray<string>) => parts.join("\n");

const grantActionDescription = (model: ReadModel, action: SessionAction): string => {
  const fallback = `${action.rpc}${action.settingKey === undefined ? "" : ` · ${action.settingKey}`}`;

  if (action.command === undefined) return fallback;

  return Command.matchOrElse(
    action.command,
    {
      StartSession: (c) =>
        lines(
          oneLine(
            `Start ${c.harness} in ${model.workspaces.get(c.workspaceId)?.name ?? c.workspaceId} · ${c.permissionMode}`
          ),
          ...placed(c.placement),
          oneLine(`Model: ${c.model ?? "Harness default"}`),
          ...chosen(c),
          promptPreview(c.prompt)
        ),
      SendTurn: (c) =>
        `Send a turn to ${sessionName(model, c.sessionId)}\n${promptPreview(c.prompt)}`,
      Interrupt: (c) =>
        lines(
          `Stop the turn in ${sessionName(model, c.sessionId)}`,
          ...(c.force === true ? ["Restarts its server, which ends other sessions' turns too"] : [])
        ),
      SetModel: (c) =>
        lines(
          oneLine(
            `Set ${sessionName(model, c.sessionId)} to ${c.model ?? "the Harness default model"}`
          ),
          ...chosen(c)
        ),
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
      StartSession: (c) => promptShown(c.prompt) && c.attachments.length === 0,
      SendTurn: (c) => promptShown(c.prompt) && c.attachments.length === 0 && c.queue !== true,
      Interrupt: () => true,
      SetModel: () => true,
      SetPermissionMode: () => true,
    },
    () => false
  );

interface GrantText {
  readonly detail: string;
  /** Absent where the detail doesn't say all the action does, or not exactly. */
  readonly textExact?: true;
}

/** What a Grant Approval says its action does. */
export const grantText = (model: ReadModel, action: SessionAction): GrantText => {
  const detail = action.detail ?? grantActionDescription(model, action);
  // A caller's own detail (`scheduleDescription`) says all of what it does.
  const whole = action.detail !== undefined || describesAll(action);

  return whole && !detail.includes(REPLACED) ? { detail, textExact: true } : { detail };
};
