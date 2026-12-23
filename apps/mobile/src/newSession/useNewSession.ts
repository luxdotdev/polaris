/**
 * A new session's state (Paper MX-AO): where it runs, the draft kept for that place, the Harness,
 * Model and permission mode, New worktree, and the first send, which creates the session.
 */
import { type SessionId, type Workspace, WorkspaceId } from "@polaris/protocol";
import { useMemo, useState } from "react";
import { useAttachments } from "../composer/useAttachments.ts";
import { useVoiceInput } from "../composer/useVoiceInput.ts";
import type { HostConnection } from "../runtime/hostConnection.ts";
import type { NewSessionApi } from "./api.ts";
import { type Draft, type DraftStore, useDraft } from "./draft.ts";
import type { HarnessOption } from "./harness.ts";
import { startLatch, takePrompt } from "./latch.ts";
import {
  branchFromPrompt,
  defaultTarget,
  failureText,
  newSessionId,
  type RecentChip,
  recentChips,
  type SheetHost,
  startCommand,
  type Target,
  worktreeCaption,
} from "./model.ts";
import {
  type PermissionChoice,
  type PermissionModeStore,
  usePermissionChoice,
} from "./permissionModes.ts";
import { type Blocker, blockerOf, sendBlocker, startChoicesOf } from "./start.ts";
import { chosenOf, StartView, startViewOf } from "./startView.ts";
import { type HarnessChoice, useSelection } from "./useSelection.ts";

export interface NewSessionInput {
  readonly hosts: ReadonlyArray<SheetHost>;
  readonly api: NewSessionApi;
  /** Opens on this Workspace (and its Host) instead of the last used one. */
  readonly workspaceId?: string;
  /** Opens on this Host (ENG-494): its last used Workspace, else its first. */
  readonly hostId?: string;
  /** Opens on this Harness when the Host lists it, ready or not. */
  readonly harness?: string;
  /** The Host's connection, for Attach and the mic; without it neither is offered. */
  readonly connectionFor: (hostId: string) => HostConnection | null;
  readonly onStarted: (hostId: string, sessionId: string) => void;
  readonly draftStore?: DraftStore;
  readonly permissionModeStore?: PermissionModeStore;
}

export interface NewSession {
  readonly target: Target | null;
  readonly host: SheetHost | null;
  readonly workspace: Workspace | null;
  readonly pick: (target: Target) => void;
  readonly recents: ReadonlyArray<RecentChip>;
  readonly draft: Draft;
  readonly choice: HarnessChoice;
  readonly view: StartView;
  /** The Harness cards under the composer: up to three, the chosen one always among them. */
  readonly cards: ReadonlyArray<HarnessOption>;
  readonly permission: PermissionChoice;
  readonly newWorktree: boolean;
  readonly setNewWorktree: (on: boolean) => void;
  /** "On: works on polaris/…" or "Off: runs in ~/code/polaris, in place"; null without a workspace. */
  readonly worktreeCaption: string | null;
  readonly attachments: ReturnType<typeof useAttachments>;
  readonly voice: ReturnType<typeof useVoiceInput>;
  /** Why Send is off ("" when the prompt is only empty); null when it can send. */
  readonly why: string | null;
  /** Beside the composer in both layouts while Send is off for a reason other than an empty prompt. */
  readonly blocker: Blocker | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly send: () => Promise<void>;
}

export const useNewSession = (input: NewSessionInput): NewSession => {
  const { hosts, api } = input;
  const [picked, setPicked] = useState<Target | null>(null);
  const fallback = defaultTarget(hosts, input.workspaceId, input.hostId);
  // The place it opened on holds, as the Desktop App's: a Host dropping shows why, never moves it.
  const [opened, setOpened] = useState<Target | null>(null);
  const target = picked ?? opened ?? fallback;

  if (opened === null && fallback !== null) setOpened(fallback);

  const host = hosts.find((h) => h.hostId === target?.hostId) ?? null;
  const workspace = host?.workspaces.find((w) => w.id === target?.workspaceId) ?? null;
  const draft = useDraft(target, input.draftStore);
  // Above the keyboard's collapse: hiding the cards never asks a Host for Models again.
  const choice = useSelection(api, host, input.harness);

  const check = { host, load: choice.load, loadedFor: choice.loadedFor, harness: choice.harness };
  const chosen = chosenOf(check);

  const permission = usePermissionChoice(host, chosen, input.permissionModeStore);
  const [newWorktree, setNewWorktree] = useState(false);
  // Chosen up front so the branch the caption shows is the one the session gets.
  const [sessionId] = useState<SessionId>(newSessionId);
  const [latch] = useState(() => startLatch());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connection = target === null ? null : input.connectionFor(target.hostId);

  const stageTarget = useMemo(
    () =>
      connection === null || target === null
        ? null
        : { connection, workspaceId: WorkspaceId.make(target.workspaceId), sessionId: null },
    [connection, target?.workspaceId]
  );

  const attachments = useAttachments(stageTarget);
  const voice = useVoiceInput({ connection, text: draft.text, onText: draft.setText });
  const view = startViewOf({ ...check, busy });
  const why = sendBlocker(host, workspace, draft.text, choice, attachments.staging, view);
  const gitRepo = workspace?.isGitRepo ?? false;

  const send = async () => {
    if (!StartView.$is("Ready")(view) || why !== null || target === null) return;

    const choices = startChoicesOf({
      sessionId,
      target,
      host,
      choice,
      permission,
      prompt: takePrompt(voice, () => draft.text),
      newWorktree: newWorktree && gitRepo,
      attachments: attachments.ids,
    });

    if (choices === null) return;

    try {
      const sent = await latch(JSON.stringify(choices), async (commandId) => {
        setBusy(true);
        setError(null);
        await api.dispatch(target.hostId, commandId, startCommand(choices));
      });

      if (!sent) return;
      permission.keep();
      attachments.clear();
      await draft.clear();
      input.onStarted(target.hostId, sessionId);
    } catch (failure) {
      setError(`Couldn't start the session: ${failureText(failure)}`);
      setBusy(false);
    }
  };

  return {
    target,
    host,
    workspace,
    pick: setPicked,
    recents: recentChips(hosts, target),
    draft,
    choice,
    view,
    cards: StartView.$is("Ready")(view) ? choice.cards : [],
    permission,
    newWorktree: newWorktree && gitRepo,
    setNewWorktree,
    worktreeCaption:
      workspace === null
        ? null
        : worktreeCaption(
            newWorktree && gitRepo,
            workspace,
            host?.homeDir ?? null,
            branchFromPrompt(draft.text, sessionId)
          ),
    attachments,
    voice,
    why,
    blocker: busy ? null : blockerOf({ host, workspace, choice, why }),
    busy,
    error,
    send,
  };
};
