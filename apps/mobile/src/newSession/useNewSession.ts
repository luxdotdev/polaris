/**
 * A new session's state (Paper MX-AO): where it runs, the draft kept for that place, the Harness,
 * Model and permission mode, New worktree, and the first send, which creates the session.
 */
import { type CommandId, type SessionId, type Workspace, WorkspaceId } from "@polaris/protocol";
import { useMemo, useState } from "react";
import { useAttachments } from "../composer/useAttachments.ts";
import { useVoiceInput } from "../composer/useVoiceInput.ts";
import type { HostConnection } from "../runtime/hostConnection.ts";
import type { NewSessionApi } from "./api.ts";
import { type Draft, type DraftStore, useDraft } from "./draft.ts";
import { ForkView } from "./forkSource.ts";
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
import { forkStart, sendFork, Unsent } from "./sendFork.ts";
import { type Blocker, blockerOf, sendBlocker, startChoicesOf } from "./start.ts";
import { chosenOf, StartView, startViewOf } from "./startView.ts";
import { type ForkChoice, useForkSource } from "./useForkSource.ts";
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
  /**
   * The fork exists, but its prompt was refused or its answer lost; told before `onStarted`.
   * Resolves whether this phone keeps a lost prompt across a restart, so the draft here can go.
   */
  readonly onUnsent?: (hostId: string, sessionId: string, unsent: Unsent) => Promise<boolean>;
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
  readonly fork: ForkChoice;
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

/** What the latched send found, read once it is done. */
interface ForkOutcome {
  unsent: Unsent | null;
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
  const selection = useSelection(api, host, input.harness);
  const fork = useForkSource(api, host, target, selection);

  const choice: HarnessChoice = {
    ...selection,
    // A Harness card, or one from the model sheet, is that Harness's own start again.
    setHarness: (kind) => {
      fork.leave();
      selection.setHarness(kind);
    },
  };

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

  const why = sendBlocker(
    host,
    workspace,
    draft.text,
    choice,
    attachments.staging,
    view,
    fork.view
  );

  const gitRepo = workspace?.isGitRepo ?? false;
  const forking = !ForkView.$is("Off")(fork.view);

  /** Runs the send once; a refusal shows over the composer and the screen stays to send again. */
  const start = async (
    failed: string,
    key: string,
    run: (commandId: CommandId) => Promise<void>
  ) => {
    try {
      return await latch(key, async (commandId) => {
        setBusy(true);
        setError(null);
        await run(commandId);
      });
    } catch (failure) {
      setError(`${failed}: ${failureText(failure)}`);
      setBusy(false);

      return false;
    }
  };

  const sendForked = async (on: Target) => {
    const command = forkStart(
      fork.view,
      sessionId,
      choice.chosen?.command ?? null,
      host?.capabilities ?? []
    );

    if (command === null) return;
    const text = takePrompt(voice, () => draft.text);
    const outcome: ForkOutcome = { unsent: null };

    // Keyed by the fork alone: a retry after a lost answer keeps its id whatever the prompt is now.
    const sent = await start("Couldn't fork", JSON.stringify(command), async (commandId) => {
      const prompt = { sessionId, text, attachments: attachments.submission().attachments };
      outcome.unsent = await sendFork(api, on.hostId, commandId, command, prompt);
    });

    if (!sent) return;
    const { unsent } = outcome;

    attachments.clear();

    // First, so the fork's thread opens with it, and the draft here stays until it is kept there.
    const held = unsent !== null && (await input.onUnsent?.(on.hostId, sessionId, unsent)) === true;

    if (unsent === null || (Unsent.$is("Refused")(unsent) ? unsent.kept : held))
      await draft.clear();
    input.onStarted(on.hostId, sessionId);
  };

  const send = async () => {
    if (!StartView.$is("Ready")(view) || why !== null || target === null) return;

    if (forking) {
      await sendForked(target);

      return;
    }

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

    const sent = await start("Couldn't start the session", JSON.stringify(choices), (commandId) =>
      api.dispatch(target.hostId, commandId, startCommand(choices))
    );

    if (!sent) return;
    permission.keep();
    attachments.clear();
    await draft.clear();
    input.onStarted(target.hostId, sessionId);
  };

  return {
    target,
    host,
    workspace,
    pick: setPicked,
    recents: recentChips(hosts, target),
    draft,
    choice,
    fork,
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
    blocker: busy ? null : blockerOf({ host, workspace, choice, why, fork: fork.view }),
    busy,
    error,
    send,
  };
};
