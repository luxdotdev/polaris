/**
 * The new-session page (DESIGN.md, New session; Paper artboard 4): the scene,
 * where it runs, the composer and the Harness choice. Sends `StartSession`,
 * or `ForkSession` then the prompt as its first Turn for "Fork a turn". The New
 * schedule page shares its scene, start choices and Harness cards from here.
 */
import { useHostSessionDefaults } from "../../settings/store.ts";
import { fastToggle } from "../../harness/model/fast.ts";
import {
  DEFAULT_PERMISSION_MODE,
  type Command,
  isKnownHarness,
  type PermissionMode,
  permissionModeFor,
  type SessionId,
  type WorkspaceId,
} from "@polaris/protocol";
import { Clearing, type Harness, Scene } from "@polaris/ui";
import { type ReactNode, useState } from "react";
import { newSessionId } from "../../../commands.ts";
import { emptyHostModel } from "../../../store/hostModel.ts";
import { useApp, useNav } from "../../../shell/hooks.ts";
import { useUploads } from "../../attachments/index.ts";
import { useSettings, withSavedModels } from "../../settings/index.ts";
import { send } from "../dispatch.ts";
import {
  defaultHarness,
  HarnessChip,
  NoHarnessChip,
  noneReady,
  HarnessChoiceRow,
  lastUsedOf,
  type ModelChoice,
  SetupNote,
  useAvailability,
  useGrantedChoice,
  useSignIn,
} from "../../harness/index.ts";
import { hasCapability, useHost } from "../hooks.ts";
import {
  defaultPlacement,
  forkStartCommands,
  type HarnessChoice,
  type PlacementChoice,
  placementDir,
  resolvePlacement,
  startCommand,
} from "../model/newSession.ts";
import { permissionLabel, permissionModesOn, startingMode } from "../model/intent.ts";
import { patchSessionUi, type SessionUi, uiKey, useSessionUi } from "../state.ts";
import { promptFor, useMentionSearch } from "../../composer/index.ts";
import { DraftComposer } from "./DraftComposer.tsx";
import { useComposerCommands } from "./useComposerCommands.ts";
import { ForkSource, type ForkSourceValue } from "./ForkSource.tsx";
import { PermissionChip, WhereLine } from "./placement.tsx";
import { HostMenu, WorkspaceMenu } from "./whereMenus.tsx";

export interface NewSessionPageProps {
  readonly hostKey: string;
  readonly workspaceId: WorkspaceId;
  /** The session exists (its feed may still be catching up): open it. */
  readonly onStarted: (sessionId: SessionId) => void;
  /** Esc leaves the page without starting anything. */
  readonly onCancel?: (() => void) | undefined;
}

type Models = Readonly<Partial<Record<Harness, ModelChoice | null>>>;

interface Choices {
  readonly choice: HarnessChoice | null;
  /** The chosen Harness is ready (or the Host couldn't say). */
  readonly startable: boolean;
  readonly models: Models;
  readonly permissionMode: PermissionMode;
  readonly placement: PlacementChoice;
  /** Settings → Sessions: what a branch taken from the prompt starts with. */
  readonly branchPrefix: string;
  readonly fork: ForkSourceValue | null;
}

/** The Harness the session runs on: the chosen one, or the forked session's. */
const harnessOf = (choices: Pick<Choices, "choice" | "fork">): Harness | null => {
  if (choices.choice === null) return null;

  if (choices.choice.kind === "harness") return choices.choice.harness;
  const kind = choices.fork?.session.harness ?? "";

  return isKnownHarness(kind) ? kind : null;
};

/** The commands a submit sends, in order; null while the page can't start anything. */
const commandsFor = (
  sessionId: SessionId,
  workspaceId: WorkspaceId,
  choices: Choices,
  ui: SessionUi
): ReadonlyArray<Command> | null => {
  const harness = harnessOf(choices);

  if (harness === null || !choices.startable) return null;
  const attachments = ui.attachments.map((a) => a.id);
  const model = choices.models[harness] ?? null;

  if (choices.choice?.kind === "fork") {
    if (choices.fork === null) return null;
    const { session, turnId } = choices.fork;

    return forkStartCommands({
      sessionId,
      fromSessionId: session.id,
      fromTurnId: turnId,
      harness,
      model,
      prompt: ui.draft,
      attachments,
    });
  }

  const start = startCommand({
    sessionId,
    workspaceId,
    harness,
    placement: resolvePlacement(choices.placement, ui.draft, sessionId, choices.branchPrefix),
    permissionMode: choices.permissionMode,
    model,
    prompt: ui.draft,
    attachments,
  });

  return start === null ? null : [start];
};

/** Sends each command in turn, stopping at the first refusal; true if the first landed. */
const sendAll = async (hostKey: string, commands: ReadonlyArray<Command>) => {
  let first = true;

  for (const command of commands) {
    const ok = await send(hostKey, command, first ? "Couldn't start the session" : "Couldn't send");

    if (!ok) return !first;
    first = false;
  }

  return true;
};

/** The composer's mono hint: the branch a new Worktree will take, once there's a prompt. */
const branchLabel = (
  placement: PlacementChoice,
  choice: HarnessChoice | null,
  draft: string,
  head: string | null
) => {
  if (placement.kind !== "new-worktree" || choice?.kind === "fork") return undefined;

  if (draft.trim() !== "") return placement.branch;
  const base = placement.base ?? head;

  return base === null ? "new worktree" : `new worktree from ${base}`;
};

/** How many unarchived sessions already run in `dir`. */
const sessionsIn = (hostModel: typeof emptyHostModel, dir: string | null) =>
  dir === null
    ? 0
    : [...hostModel.sessions.values()].filter(
        ({ session }) => session.cwd === dir && session.state !== "archived"
      ).length;

/** The mode a new session starts in: the pick, else the Harness's default, else the app's. */
const startingModeOf = ({
  picked,
  chosen,
  defaults,
  capabilities,
  offered,
  harnessName,
}: {
  readonly picked: PermissionMode | null;
  readonly chosen: Harness | null;
  readonly defaults: ReturnType<typeof useHostSessionDefaults>;
  readonly capabilities: Parameters<typeof permissionModeFor>[1];
  readonly offered: ReturnType<typeof permissionModesOn>;
  readonly harnessName: string | undefined;
}) => {
  const saved = chosen === null ? undefined : defaults[chosen]?.permissionMode;

  // A Host without plan mode starts the session supervised instead; a Harness that
  // can't keep the mode asked for starts on auto-edits, with a note (ENG-1052).
  return startingMode({
    wanted: permissionModeFor(picked ?? saved ?? DEFAULT_PERMISSION_MODE, capabilities),
    offered,
    harnessName: harnessName ?? chosen ?? "",
  });
};

/** The page's frame: the night-sky scene (dawn in light), kicker, headline and where line. */
export const NewPageScene = ({
  testId,
  kicker,
  headline,
  where,
  children,
}: {
  readonly testId: string;
  readonly kicker: string;
  readonly headline: string;
  readonly where: ReactNode;
  readonly children: ReactNode;
}) => (
  <Scene
    className="flex h-full min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 pt-[92px]"
    data-testid={testId}
  >
    <Clearing className="flex flex-col items-center gap-2 px-20 pt-7 pb-8 text-center">
      <p className="text-caption text-starlight-text font-medium tracking-[0.02em]">{kicker}</p>
      <h1 className="text-display text-text-strong tracking-[-0.015em]">{headline}</h1>
      {where}
    </Clearing>
    <div className="flex w-full max-w-[640px] flex-col gap-3.5 pt-1 pb-10">{children}</div>
  </Scene>
);

/** What a new page starts with: the Harness, its Model and effort, and the permission mode. */
export const useStartChoices = (hostKey: string, fork: ForkSourceValue | null = null) => {
  const host = useHost(hostKey);
  const hostModel = useApp((s) => s.hostModels[hostKey]) ?? emptyHostModel;
  const [picked, setPicked] = useState<HarnessChoice | null>(null);
  const [models, setModels] = useState<Models>({});
  const { options, loading } = useAvailability(hostKey);
  const signIn = useSignIn(hostKey);
  const [permissionPick, setPermissionMode] = useState<PermissionMode | null>(null);
  const defaults = useHostSessionDefaults(hostKey);
  const [pickerOpen, setPickerOpen] = useState(false);

  const lastUsed = lastUsedOf([...hostModel.sessions.values()].map(({ session }) => session));
  const fallback = defaultHarness(options, lastUsed);

  const choice: HarnessChoice | null =
    picked ?? (fallback === null ? null : { kind: "harness", harness: fallback });

  const option = options.find((o) => choice?.kind === "harness" && o.kind === choice.harness);
  const chosen = harnessOf({ choice, fork });
  const saved = withSavedModels(models, defaults);
  // A saved Model the account can't run (a gated one, ENG-1084) starts on the default instead.
  const gated = useGrantedChoice(hostKey, chosen, chosen === null ? null : (saved[chosen] ?? null));

  const startModels: Models =
    chosen === null || gated.note === null ? saved : { ...saved, [chosen]: gated.choice };

  const capabilities = host?.status.capabilities ?? [];
  const chosenOption = options.find((o) => o.kind === chosen);
  const offeredModes = permissionModesOn(capabilities, chosenOption?.permissionModes);

  const starting = startingModeOf({
    picked: permissionPick,
    chosen,
    defaults,
    capabilities,
    offered: offeredModes,
    harnessName: chosenOption?.name,
  });

  return {
    host,
    hostModel,
    options,
    loading,
    signIn,
    lastUsed,
    choice,
    setPicked,
    option,
    chosen,
    models: startModels,
    setModels: (next: Models) => setModels(next),
    gated,
    offeredModes,
    starting,
    setPermissionMode,
    pickerOpen,
    setPickerOpen,
    startable: option?.startable ?? choice?.kind === "fork",
    /** No Harness chosen (none ready, or still checking): a neutral composer, never @claude. */
    hue: (chosen ?? option?.kind ?? null) satisfies Harness | null,
  };
};

export type StartChoices = ReturnType<typeof useStartChoices>;

/** The composer's chip: the chosen Harness with its Model menu, or the neutral one. */
export const StartPicker = ({
  hostKey,
  start,
}: {
  readonly hostKey: string;
  readonly start: StartChoices;
}) => {
  const { hue, models, host } = start;

  return hue === null ? (
    <NoHarnessChip loading={start.loading} />
  ) : (
    <HarnessChip
      key={hue}
      hostKey={hostKey}
      harness={hue}
      model={models[hue]?.model ?? null}
      effort={models[hue]?.effort ?? null}
      serviceTier={models[hue]?.serviceTier ?? null}
      fastAvailable={hasCapability(host, "session.service-tier")}
      disabled={!start.startable}
      onModel={(next) => start.setModels({ ...models, [hue]: next })}
      open={start.pickerOpen}
      onOpenChange={start.setPickerOpen}
      harnesses={{
        onPick: (o) => start.setPicked({ kind: "harness", harness: o.kind }),
        verb: (o) => o.name,
      }}
    />
  );
};

/** The permission mode chip after the Harness chip. */
export const StartTools = ({ start }: { readonly start: StartChoices }) => (
  <PermissionChip
    value={start.starting.mode}
    onChange={start.setPermissionMode}
    modes={start.offeredModes}
  />
);

/** Why the start differs from what was picked: the permission mode, a gated Model. */
export const StartNotes = ({
  start,
  noun,
}: {
  readonly start: StartChoices;
  /** "this session", "each session". */
  readonly noun: string;
}) => (
  <>
    {start.starting.note === null ? null : (
      <p className="text-caption text-text-subtle -mt-1.5 px-3" data-testid="permission-note">
        {start.starting.note}, so {noun} starts on {permissionLabel(start.starting.mode)}.
      </p>
    )}
    {start.gated.note === null ? null : (
      <p className="text-caption text-text-subtle -mt-1.5 px-3" data-testid="model-note">
        {start.gated.note}
      </p>
    )}
  </>
);

/** The Harness cards, with setup for one that isn't ready. */
export const StartCards = ({
  hostKey,
  start,
  canFork,
}: {
  readonly hostKey: string;
  readonly start: StartChoices;
  readonly canFork: boolean;
}) => (
  <>
    <HarnessChoiceRow
      hostKey={hostKey}
      options={start.options}
      lastUsed={start.lastUsed}
      picked={start.models}
      value={start.choice}
      onChange={start.setPicked}
      canFork={canFork}
      loading={start.loading}
      onSignIn={start.signIn.begin}
    />
    {start.option !== undefined && !start.option.startable && !noneReady(start.options) ? (
      <SetupNote option={start.option} onSignIn={start.signIn.begin} />
    ) : null}
    {start.signIn.dialog}
  </>
);

export const NewSessionPage = ({
  hostKey,
  workspaceId,
  onStarted,
  onCancel,
}: NewSessionPageProps) => {
  const [fork, setFork] = useState<ForkSourceValue | null>(null);
  const start = useStartChoices(hostKey, fork);
  const { host, hostModel, choice, chosen } = start;
  const workspace = hostModel.workspaces.get(workspaceId);
  const key = uiKey(hostKey, `new:${workspaceId}`);
  const ui = useSessionUi(key);
  // Another New session while this page is open focuses the prompt again.
  const asked = useNav((s) => s.newSessionAsks);
  const prefs = useSettings((s) => s.sessions);
  const [placement, setPlacement] = useState<PlacementChoice | null>(null);
  // Chosen up front so the branch the composer shows is the one the session gets.
  const [sessionId, setSessionId] = useState(newSessionId);
  const [forkSession, setForkSession] = useState<SessionId | null>(null);
  const [busy, setBusy] = useState(false);

  const { upload, uploads } = useUploads(
    { hostKey, workspaceId, sessionId: null, copyTo: null },
    (staged) => patchSessionUi(key, (u) => ({ attachments: [...u.attachments, staged] }))
  );

  const commandList = useComposerCommands({
    hostKey,
    workspaceId,
    harness: chosen,
    cwd: workspace?.path ?? null,
    openModels: () => start.setPickerOpen(true),
    toggleFast: fastToggle(
      chosen === "codex" && hasCapability(host, "session.service-tier"),
      undefined,
      start.models.codex ?? { model: null, effort: null },
      (next) => start.setModels({ ...start.models, codex: next })
    ),
  });

  const mentions = useMentionSearch(
    hostKey,
    workspace?.path ?? null,
    hasCapability(host, "files.search")
  );
  // What the session's first Turn sends: a Codex custom prompt goes expanded.

  const sent = { ...ui, draft: promptFor(ui.draft, commandList.options) };

  if (workspace === undefined) return <Scene className="h-full flex-1" data-testid="new-session" />;
  const where = placement ?? defaultPlacement(workspace.isGitRepo, prefs.newWorktree);
  // The checked-out branch: a new Worktree with no base picked starts there.

  const head =
    [...hostModel.worktrees.values()].find((w) => w.workspaceId === workspaceId && w.isMain)
      ?.branch ?? null;

  const dir = placementDir(where, workspace.path);

  const others = sessionsIn(hostModel, dir);

  const choices: Choices = {
    choice,
    startable: start.startable,
    models: start.models,
    permissionMode: start.starting.mode,
    placement: where,
    branchPrefix: prefs.branchPrefix,
    fork,
  };

  // A gated saved Model waits for the listing that says whether the account can run it.
  const canSubmit =
    !busy && !start.gated.waiting && commandsFor(sessionId, workspaceId, choices, sent) !== null;

  const shown = resolvePlacement(where, ui.draft, sessionId, prefs.branchPrefix);

  const whereMenu = { host, hostKey, workspaceId, draft: ui.draft };

  const submit = () => {
    const commands = commandsFor(sessionId, workspaceId, choices, sent);

    if (!canSubmit || commands === null) return;
    setBusy(true);
    void sendAll(hostKey, commands).then((started) => {
      setBusy(false);

      if (!started) return;
      patchSessionUi(key, () => ({
        draft: "",
        attachments: [],
        docsPrefill: null,
        docsNotice: null,
      }));
      setSessionId(newSessionId());
      onStarted(sessionId);
    });
  };

  return (
    <NewPageScene
      testId="new-session"
      kicker={`New session · ${workspace.name}`}
      headline="What should happen next?"
      where={
        <WhereLine
          hostLabel={<HostMenu {...whereMenu} />}
          path={<WorkspaceMenu {...whereMenu} path={workspace.path} />}
          placement={where}
          worktrees={[...hostModel.worktrees.values()].filter(
            (w) => w.workspaceId === workspaceId && !w.isMain
          )}
          canWorktree={workspace.isGitRepo}
          head={head}
          others={others}
          onChange={setPlacement}
        />
      }
    >
      <DraftComposer
        className="rounded-card"
        harness={start.hue ?? ""}
        autoFocus
        focusKey={asked}
        picker={<StartPicker hostKey={hostKey} start={start} />}
        tools={<StartTools start={start} />}
        value={ui.draft}
        onChange={(text) =>
          patchSessionUi(key, (current) => ({
            draft: text,
            docsNotice: text === current.draft ? current.docsNotice : null,
          }))
        }
        onSubmit={submit}
        canSubmit={canSubmit}
        placeholder="Describe the change"
        onEscape={onCancel}
        attachments={ui.attachments}
        uploads={uploads}
        onFiles={hasCapability(host, "attachments.stage") ? upload : undefined}
        onRemoveAttachment={(a) =>
          patchSessionUi(key, (u) => ({ attachments: u.attachments.filter((x) => x !== a) }))
        }
        branch={branchLabel(shown, choice, ui.draft, head)}
        prominentSend
        commands={commandList}
        mentions={mentions}
      />
      {ui.docsPrefill === null || !ui.draft.startsWith(ui.docsPrefill.prompt) ? null : (
        <p className="text-caption text-text-subtle -mt-1.5 px-3">
          From Polaris docs · {ui.docsPrefill.title}
        </p>
      )}
      {ui.docsNotice === null ? null : (
        <p className="text-caption text-text-subtle -mt-1.5 px-3" role="status">
          {ui.docsNotice}
        </p>
      )}
      <StartNotes start={start} noun="this session" />
      <StartCards hostKey={hostKey} start={start} canFork={hasCapability(host, "session.fork")} />
      {choice?.kind === "fork" ? (
        <ForkSource
          hostKey={hostKey}
          workspaceId={workspaceId}
          sessionId={forkSession}
          onSession={setForkSession}
          onChange={setFork}
        />
      ) : null}
    </NewPageScene>
  );
};
