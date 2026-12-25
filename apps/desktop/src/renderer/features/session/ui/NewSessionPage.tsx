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
  type PermissionMode,
  permissionModeFor,
  type SessionId,
  type WorkspaceId,
} from "@polaris/protocol";
import { Clearing, type Harness, Scene } from "@polaris/ui";
import { Data } from "effect";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { newSessionId, Placement } from "../../../commands.ts";
import { emptyHostModel } from "../../../store/hostModel.ts";
import { useApp, useNav } from "../../../shell/hooks.ts";
import { useUploads } from "../../attachments/index.ts";
import { useSettings, withSavedModels } from "../../settings/index.ts";
import { mayDispatch, mayPlace } from "../deviceGrants.ts";
import { send } from "../dispatch.ts";
import {
  HarnessChip,
  NoHarnessChip,
  HarnessChoiceRow,
  type ModelChoice,
  SetupNote,
  useAvailability,
  useGrantedChoice,
  useHeldDefault,
  useSignIn,
} from "../../harness/index.ts";
import { canFork, hasCapability, useHost } from "../hooks.ts";
import {
  defaultPlacement,
  forkStartCommands,
  type HarnessChoice,
  type PlacementChoice,
  placementDir,
  resolvePlacement,
  startCommand,
  toPlacement,
} from "../model/newSession.ts";
import { permissionLabel, permissionModesOn, startingMode } from "../model/intent.ts";
import {
  keepStart,
  type KeptStart,
  patchSessionUi,
  readSessionUi,
  type SessionUi,
  uiKey,
  useSessionUi,
} from "../state.ts";
import { promptFor, useMentionSearch } from "../../composer/index.ts";
import { DraftComposer } from "./DraftComposer.tsx";
import { useComposerCommands } from "./useComposerCommands.ts";
import { ForkSource, type ForkSourceValue } from "./ForkSource.tsx";
import { forkPage, forkPicks } from "./forkSourceView.ts";
import { markStarting } from "../starting.ts";
import { PermissionChip, WhereLine } from "./placement.tsx";
import { HostMenu, WorkspaceMenu } from "./whereMenus.tsx";
import { harnessOfView, HarnessView, harnessViewOf } from "./newSessionHarness.ts";

export interface NewSessionPageProps {
  readonly hostKey: string;
  readonly workspaceId: WorkspaceId;
  /** The session exists (its feed may still be catching up): open it. */
  readonly onStarted: (sessionId: SessionId) => void;
  /** Esc leaves the page without starting anything. */
  readonly onCancel?: (() => void) | undefined;
}

/** Any existing Worktree: whether this Client may start in one at all. */
const EXISTING_PROBE = Placement.ExistingWorktree({ path: "" });

type Models = Readonly<Partial<Record<Harness, ModelChoice | null>>>;

interface Choices {
  readonly choice: HarnessChoice | null;
  /** The Harness the session runs on: the chosen one, or the forked session's. */
  readonly harness: Harness | null;
  /** The chosen Harness is ready (or the Host couldn't say). */
  readonly startable: boolean;
  readonly models: Models;
  readonly permissionMode: PermissionMode;
  readonly placement: PlacementChoice;
  /** Settings → Sessions: what a branch taken from the prompt starts with. */
  readonly branchPrefix: string;
  readonly fork: ForkSourceValue | null;
}

/** The commands a submit sends, in order; null while the page can't start anything. */
const commandsFor = (
  sessionId: SessionId,
  workspaceId: WorkspaceId,
  choices: Choices,
  ui: SessionUi
): ReadonlyArray<Command> | null => {
  const { harness } = choices;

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

type Submitted = Data.TaggedEnum<{
  /** The start or fork was refused: nothing exists. */
  Refused: Record<never, never>;
  Started: Record<never, never>;
  /** The fork exists but its prompt was refused. */
  Unsent: Record<never, never>;
}>;

const Submitted = Data.taggedEnum<Submitted>();

/** Sends each command in turn, stopping at the first refusal. */
const sendAll = async (hostKey: string, commands: ReadonlyArray<Command>) => {
  let first = true;

  for (const command of commands) {
    const ok = await send(hostKey, command, first ? "Couldn't start the session" : "Couldn't send");

    if (!ok) return first ? Submitted.Refused() : Submitted.Unsent();
    first = false;
  }

  return Submitted.Started();
};

/** The picker while no Harness is chosen to run. */
const PickerNote = ({ children }: { readonly children: string }) => (
  <span
    className="rounded-control bg-fill-selected text-caption text-text-subtle inline-flex h-[26px] shrink-0 items-center px-2"
    data-testid="model-picker"
  >
    {children}
  </span>
);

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

/** State that belongs to one Host: another Host starts from `initial` (no pick it can't take). */
const useHostScoped = <T,>(hostKey: string, initial: T) => {
  const [state, setState] = useState<{ readonly hostKey: string; readonly value: T }>({
    hostKey,
    value: initial,
  });

  const value = state.hostKey === hostKey ? state.value : initial;

  return [value, (next: T) => setState({ hostKey, value: next })] as const;
};

const NO_MODELS: Models = {};

interface Stripped {
  readonly models: Models;
  /** Some pick had Daybreak on. */
  readonly dropped: boolean;
}

/** Every pick with Daybreak turned off. */
const withoutDaybreak = (models: Models): Stripped => {
  const off: Record<string, ModelChoice | null | undefined> = {};

  for (const [kind, m] of Object.entries(models))
    if (m?.daybreak === true) off[kind] = { ...m, daybreak: false };

  return { models: { ...models, ...off }, dropped: Object.keys(off).length > 0 };
};

export interface StartOptions {
  /** What this page starts can carry Daybreak; a Schedule can't on an older Daemon (ADR 0147). */
  readonly daybreak?: boolean;
  /** The page's `uiKey`: leaving it keeps the Harness and Models with the draft until it is sent. */
  readonly keep?: string;
}

/** Keeps `start` under `key` when the page is left; the returned call drops it, once sent. */
const useKeep = (key: string | undefined, start: KeptStart | null) => {
  const latest = useRef(start);
  const sent = useRef(false);

  // The page's own cleanup runs before this, so moving to another key keeps what the old one showed.
  useEffect(() => {
    latest.current = start;
  });

  useEffect(() => {
    if (key === undefined) return undefined;

    return () => keepStart(key, sent.current ? null : latest.current);
  }, [key]);

  return () => {
    sent.current = true;
  };
};

/** What a new page starts with: the Harness, its Model and effort, and the permission mode. */
export const useStartChoices = (
  hostKey: string,
  fork: ForkSourceValue | null = null,
  { daybreak = true, keep }: StartOptions = {}
) => {
  const host = useHost(hostKey);
  const hostModel = useApp((s) => s.hostModels[hostKey]) ?? emptyHostModel;
  const kept = keep === undefined ? null : readSessionUi(keep).start;

  const [picked, setPicked] = useState<HarnessChoice | null>(
    kept?.picked === true ? { kind: "harness", harness: kept.harness } : null
  );

  const [models, setModels] = useHostScoped<Models>(hostKey, kept?.models ?? NO_MODELS);
  const { options, check } = useAvailability(hostKey);
  const signIn = useSignIn(hostKey);
  const [permissionPick, setPermissionMode] = useState<PermissionMode | null>(null);
  const defaults = useHostSessionDefaults(hostKey);
  const [pickerOpen, setPickerOpen] = useState(false);

  const { harness: fallback, lastUsed } = useHeldDefault(hostKey, options, kept?.harness);

  const choice: HarnessChoice | null =
    picked ?? (fallback === null ? null : { kind: "harness", harness: fallback });

  const view = harnessViewOf({
    choice,
    forkHarness: fork?.session.harness ?? null,
    options,
    check,
  });

  const chosen = harnessOfView(view);

  const sent = useKeep(
    keep,
    chosen === null || choice?.kind === "fork"
      ? null
      : { harness: chosen, picked: picked !== null || Object.keys(models).length > 0, models }
  );

  const forwarded = withSavedModels(models, defaults, {
    daybreak: hasCapability(host, "session.daybreak"),
  });

  // A page that can't carry Daybreak shows a migrated Daybreak default off, and says so.
  const stripped = daybreak ? { models: forwarded, dropped: false } : withoutDaybreak(forwarded);

  const saved = stripped.models;

  const droppedDaybreak =
    chosen !== null && stripped.dropped && forwarded[chosen]?.daybreak === true;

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
    signIn,
    lastUsed,
    choice,
    setPicked,
    view,
    chosen,
    models: startModels,
    setModels: (next: Models) => setModels(next),
    gated,
    /** The page can carry Daybreak. */
    daybreak,
    /** A saved default had Daybreak on, and this page starts it without. */
    droppedDaybreak,
    offeredModes,
    starting,
    setPermissionMode,
    pickerOpen,
    setPickerOpen,
    startable: HarnessView.$is("Chosen")(view) && view.startable,
    /** What the page held went out: the next one starts from the default. */
    sent,
    /** No Harness chosen (none ready, still checking, no fork source): neutral, never @claude. */
    hue: chosen,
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
  const { models, host } = start;

  return HarnessView.$match(start.view, {
    NoHarness: ({ check }) => <NoHarnessChip check={check} />,
    ChooseSource: () => <PickerNote>Choose a turn to fork</PickerNote>,
    Unsupported: ({ kind }) => <PickerNote>{`${kind} isn't supported here`}</PickerNote>,
    Chosen: ({ harness }) => (
      <HarnessChip
        key={harness}
        hostKey={hostKey}
        harness={harness}
        model={models[harness]?.model ?? null}
        effort={models[harness]?.effort ?? null}
        serviceTier={models[harness]?.serviceTier ?? null}
        daybreak={models[harness]?.daybreak}
        withoutDaybreak={!start.daybreak}
        fastAvailable={hasCapability(host, "session.service-tier")}
        disabled={!start.startable}
        onModel={(next) => start.setModels({ ...models, [harness]: next })}
        open={start.pickerOpen}
        onOpenChange={start.setPickerOpen}
        harnesses={{
          onPick: (o) => start.setPicked({ kind: "harness", harness: o.kind }),
          verb: (o) => o.name,
        }}
      />
    ),
  });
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
    {start.droppedDaybreak ? (
      <p className="text-caption text-text-subtle -mt-1.5 px-3" data-testid="daybreak-note">
        {`This host's daemon can't schedule Daybreak yet, so ${noun} starts without it.`}
      </p>
    ) : null}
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
      onSignIn={start.signIn.begin}
    />
    {HarnessView.$is("Chosen")(start.view) && start.view.setup !== null ? (
      <SetupNote option={start.view.setup} onSignIn={start.signIn.begin} />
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
  const key = uiKey(hostKey, `new:${workspaceId}`);
  const start = useStartChoices(hostKey, fork, { keep: key });
  const { host, hostModel, choice, chosen } = start;
  const workspace = hostModel.workspaces.get(workspaceId);
  const ui = useSessionUi(key);
  // Another New session while this page is open focuses the prompt again.
  const asked = useNav((s) => s.newSessionAsks);
  const prefs = useSettings((s) => s.sessions);
  const [placement, setPlacement] = useState<PlacementChoice | null>(null);
  // Chosen up front so the branch the composer shows is the one the session gets.
  const [sessionId, setSessionId] = useState(newSessionId);
  const [forkSession, setForkSession] = useState<SessionId | null>(null);
  const [busy, setBusy] = useState(false);
  const page = forkPage(hostKey, workspaceId);

  // The picked Turn outlives leaving Fork a turn, not the page.
  useEffect(() => () => forkPicks.forget(page), [page]);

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
  const fallback = defaultPlacement(workspace.isGitRepo, prefs.newWorktree);
  const picked = placement ?? fallback;
  // A placement this Client may not start in (a Linked Device's existing Worktree) falls back.
  const where = mayPlace(toPlacement(picked)) ? picked : fallback;
  // The checked-out branch: a new Worktree with no base picked starts there.

  const head =
    [...hostModel.worktrees.values()].find((w) => w.workspaceId === workspaceId && w.isMain)
      ?.branch ?? null;

  const dir = placementDir(where, workspace.path);

  const others = sessionsIn(hostModel, dir);

  const choices: Choices = {
    choice,
    harness: chosen,
    startable: start.startable,
    models: start.models,
    permissionMode: start.starting.mode,
    placement: where,
    branchPrefix: prefs.branchPrefix,
    fork,
  };

  // A gated saved Model waits for the listing that says whether the account can run it.
  const ready = commandsFor(sessionId, workspaceId, choices, sent);

  const canSubmit =
    !busy && !start.gated.waiting && ready !== null && ready.every((c) => mayDispatch(c));

  const shown = resolvePlacement(where, ui.draft, sessionId, prefs.branchPrefix);

  const whereMenu = { host, hostKey, workspaceId, draft: ui.draft };

  const submit = () => {
    const commands = commandsFor(sessionId, workspaceId, choices, sent);

    if (!canSubmit || commands === null) return;
    setBusy(true);
    const { draft, attachments } = ui;

    void sendAll(hostKey, commands).then((outcome) => {
      setBusy(false);

      if (Submitted.$is("Refused")(outcome)) return;

      // The fork opens with the refused prompt in its own composer, to send again.
      if (Submitted.$is("Unsent")(outcome))
        patchSessionUi(uiKey(hostKey, sessionId), () => ({ draft, attachments }));
      patchSessionUi(key, () => ({
        draft: "",
        attachments: [],
        docsPrefill: null,
        docsNotice: null,
        start: null,
      }));
      start.sent();
      setSessionId(newSessionId());
      markStarting(hostKey, sessionId);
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
          worktrees={
            mayPlace(EXISTING_PROBE)
              ? [...hostModel.worktrees.values()].filter(
                  (w) => w.workspaceId === workspaceId && !w.isMain
                )
              : []
          }
          canWorktree={workspace.isGitRepo}
          head={head}
          others={others}
          onChange={setPlacement}
        />
      }
    >
      <DraftComposer
        hostKey={hostKey}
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
      <StartCards hostKey={hostKey} start={start} canFork={canFork(host)} />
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
