/**
 * The shell's command handlers (ids in `shared/keymap.ts`): views, the jump
 * menu and shortcut help, moving between sessions, and the selected
 * session's actions. Session actions use the session feature's command
 * builders and reach its composer through its test id, without editing it.
 */
import type { SessionId } from "@polaris/protocol";
import { hasClientCapability, polaris } from "../features/bridge.ts";
import { viewOffered } from "../features/settings/model/views.ts";
import { Commands } from "../commands.ts";
import { harnessBackgroundsCommands } from "../features/harness/index.ts";
import { tracesUnavailable } from "../features/traces/index.ts";
import { approve, deny } from "../features/needs-you/respond.ts";
import { archiveSession } from "../features/session/archive.ts";
import { mayDispatchKind } from "../features/session/deviceGrants.ts";
import { runInBackground, send } from "../features/session/dispatch.ts";
import { foregroundCommands } from "../features/session/model/running.ts";
import { toggleOutput } from "../features/session/index.ts";
import { interruptCommand, type ShownTurn } from "../features/session/model/intent.ts";
import type { ContextKey, ContextValue } from "../../shared/keymap.ts";
import type { CommandHandlers, ContextPart } from "../routes/commands.ts";
import type { Navigation } from "../routes/navigation.ts";
import { type Selection, type SessionSort, sessionOrder } from "../routes/selection.ts";
import { Stage, stageOf } from "../routes/stage.ts";
import { byTier, tierOf } from "../features/sessions/model/tiers.ts";
import { activeSessions } from "../routes/topBar.ts";
import type { SessionEntry } from "../store/hostModel.ts";
import { setAppearance, setSessionPrefs, settingsStore } from "../features/settings/index.ts";
import { type AppState, type Connection, sessionKey } from "../store/store.ts";
import { hostApprovalKey } from "../../shared/approvalKey.ts";
import { approvalInView, revealIfCovered } from "./approvalInView.ts";
import { openFeedback } from "../feedback/index.ts";

const ordered = (entries: ReadonlyArray<SessionEntry>, sort: SessionSort) =>
  sort === "active" ? byTier(entries, tierOf) : entries;

/** The sessions the sidebar lists, in its order: ⌘⌥↑/↓ walk them. */
export const sidebarSessions = (
  selection: Selection,
  app: AppState,
  sort: SessionSort = "newest"
): ReadonlyArray<SessionEntry> => {
  const model = selection.hostKey === null ? undefined : app.hostModels[selection.hostKey];

  if (model === undefined) return [];

  return selection.workspaceId === null
    ? []
    : ordered([...activeSessions(model, selection.workspaceId)].sort(sessionOrder), sort);
};

/** The session `step` rows away from the selected one, wrapping around. */
export const stepSession = (
  list: ReadonlyArray<SessionEntry>,
  current: SessionId | null,
  step: number
): SessionEntry | undefined => {
  if (list.length === 0) return undefined;
  const at = list.findIndex((e) => e.session.id === current);

  if (at === -1) return step > 0 ? list[0] : list.at(-1);

  return list[(at + step + list.length) % list.length];
};

/** The shell's facts for `when` conditions and titles: the selected Workspace and session. */
export const shellContext =
  ({ connection, navigation }: Omit<ShellCommandsInput, "dark">) =>
  (): ContextPart => {
    const selection = navigation.current();
    const { hostKey, workspaceId, sessionId } = selection;
    const stage = stageOf(selection);
    // A mode's commands follow its view on stage, so Settings over Edit turns them off.
    const mode = Stage.$is("View")(stage) ? stage.mode : null;
    const model = hostKey === null ? undefined : connection.store.getState().hostModels[hostKey];
    const workspace = workspaceId === null ? undefined : model?.workspaces.get(workspaceId)?.name;
    const session = sessionId === null ? undefined : model?.sessions.get(sessionId)?.session;

    const values: Partial<Record<ContextValue, string>> = {};

    if (workspace !== undefined) values.workspace = workspace;

    if (session !== undefined) values.session = session.title || "Untitled session";

    const keys: Array<ContextKey> = workspace === undefined ? [] : ["workspace"];

    if (mode === "edit") keys.push("mode.edit");

    if (mode === "data") keys.push("mode.data");

    if (mode === "traces") keys.push("mode.traces");

    if (mode === "requests") keys.push("mode.requests");

    return { keys, values };
  };

export interface ShellCommandsInput {
  readonly connection: Connection;
  readonly navigation: Navigation;
  /** Whether the window is dark right now (the theme toggle flips it). */
  readonly dark: () => boolean;
}

const COMPOSER = '[data-testid="composer-input"]';

export const shellCommands = ({
  connection,
  navigation,
  dark,
}: ShellCommandsInput): CommandHandlers => {
  const { actions } = navigation;
  const app = () => connection.store.getState();

  /** Your own session on stage; a shared one, Settings, another view or a page has none. */
  const selected = () => {
    const stage = stageOf(navigation.current());

    if (!Stage.$is("Session")(stage)) return null;
    const { hostKey, sessionId } = stage;
    const entry = app().hostModels[hostKey]?.sessions.get(sessionId);

    return entry === undefined ? null : { hostKey, entry };
  };

  const step = (by: number) => () => {
    const selection = navigation.current();
    const listed = sidebarSessions(selection, app(), navigation.store.getState().sessionSort);

    const next = stepSession(listed, selection.sessionId, by);

    if (next !== undefined && selection.hostKey !== null) {
      actions.selectSession({ hostKey: selection.hostKey, sessionId: next.session.id });
    }
  };

  /** The latest Turn; before the session's own feed lands, as the Host's list knows it. */
  const lastTurn = (hostKey: string, entry: SessionEntry): ShownTurn | null =>
    app().sessions[sessionKey(hostKey, entry.session.id)]?.turns.at(-1)?.turn ??
    (entry.session.state === "working"
      ? { id: entry.lastTurnId ?? null, status: "working" }
      : null);

  const interrupt = () => {
    const s = selected();

    return s === null ? null : interruptCommand(s.entry.session.id, lastTurn(s.hostKey, s.entry));
  };

  const inView = () => {
    const s = selected();
    const request = s === null ? null : approvalInView(s.hostKey, s.entry.pendingApprovals);

    return s === null || request === null
      ? null
      : { hostKey: s.hostKey, sessionId: s.entry.session.id, request };
  };

  /**
   * The approval in view, answered as its card would (a Data Source Approval's scope). Under
   * Output's overlay the first press only shows the card.
   */
  const answer = (approving: boolean) => () => {
    const target = inView();

    if (target === null) return;

    if (revealIfCovered(hostApprovalKey(target.hostKey, target.request))) return;
    void (approving ? approve(target) : deny(target));
  };

  /** Ctrl-B, as in Claude Code: only while the session's Turn waits on a command it can move. */
  const backgroundable = () => {
    const s = selected();

    if (s === null) return null;
    const { id, harness } = s.entry.session;
    const host = app().hosts.find((h) => h.key === s.hostKey);
    const turn = app().sessions[sessionKey(s.hostKey, id)]?.turns.at(-1);

    return host?.status.capabilities.includes("session.background-command") === true &&
      mayDispatchKind("BackgroundCommand") &&
      harnessBackgroundsCommands(s.hostKey, harness) &&
      foregroundCommands(turn).length > 0
      ? { hostKey: s.hostKey, sessionId: id }
      : null;
  };

  const hasApproval = () => inView() !== null;

  return {
    "view.orchestrate": { run: () => actions.setMode("orchestrate") },
    "view.review": { run: () => actions.setMode("review") },
    "view.edit": {
      run: () => actions.setMode("edit"),
      enabled: () => hasClientCapability("editor"),
    },
    "view.data": { run: () => actions.setMode("data"), enabled: () => viewOffered("data") },
    "view.traces": {
      run: () => actions.setMode("traces"),
      enabled: () => {
        const { hostKey } = navigation.current();

        return (
          viewOffered("traces") &&
          tracesUnavailable(app().hosts.find((h) => h.key === hostKey)) === null
        );
      },
    },
    "view.requests": {
      run: () => actions.setMode("requests"),
      enabled: () => viewOffered("requests"),
    },
    "view.vulnerabilities": {
      run: () => actions.setMode("vulnerabilities"),
      enabled: () => viewOffered("vulnerabilities"),
    },
    "view.exposure": {
      run: () => actions.setMode("exposure"),
      enabled: () => viewOffered("exposure"),
    },
    "view.wordWrap": {
      run: () => setAppearance({ wordWrap: !settingsStore.getState().appearance.wordWrap }),
    },
    "view.output": {
      run: () => {
        const s = selected();

        if (s !== null) {
          const { id, workspaceId } = s.entry.session;

          toggleOutput({ hostKey: s.hostKey, workspaceId }, id);
        }
      },
      enabled: () => selected() !== null,
    },
    "jump.open": { run: actions.openJump },
    "palette.open": { run: () => actions.setPaletteOpen(true) },
    "help.shortcuts": { run: () => actions.setHelpOpen(true) },
    "feedback.open": {
      run: () => openFeedback(),
      enabled: () => hasClientCapability("clientTelemetry"),
    },
    "session.new": {
      run: actions.startNewSession,
      // With no Workspace, onboarding starts it in the Host's home directory.
      enabled: () => navigation.current().hostKey !== null,
    },
    "session.next": { run: step(1) },
    "session.previous": { run: step(-1) },
    "navigation.back": { run: actions.back, enabled: actions.canGoBack },
    "navigation.forward": { run: actions.forward, enabled: actions.canGoForward },
    "session.focusComposer": {
      run: () => document.querySelector<HTMLElement>(COMPOSER)?.focus(),
      enabled: () => document.querySelector(COMPOSER) !== null,
    },
    "session.interrupt": {
      run: () => {
        const s = selected();
        const command = interrupt();

        if (s !== null && command !== null) void send(s.hostKey, command, "Couldn't stop");
      },
      enabled: () => interrupt() !== null,
    },
    "session.background": {
      run: () => {
        const target = backgroundable();

        if (target !== null) void runInBackground(target.hostKey, target.sessionId, null);
      },
      enabled: () => backgroundable() !== null,
    },
    "approval.approve": { run: answer(true), enabled: hasApproval },
    "approval.deny": { run: answer(false), enabled: hasApproval },
    "session.archive": {
      run: () => {
        const s = selected();

        if (s !== null) void archiveSession(s.hostKey, s.entry.session.id, s.entry.session.title);
      },
      enabled: () => {
        const s = selected();

        return s !== null && s.entry.session.state !== "archived";
      },
    },
    "session.openInTerminal": {
      run: () => {
        const s = selected();

        if (s !== null) {
          void send(
            s.hostKey,
            Commands.OpenInTerminal({ sessionId: s.entry.session.id }),
            "Couldn't open in terminal"
          );
        }
      },
      enabled: () => {
        if (!hasClientCapability("terminal")) return false;
        const s = selected();
        const host = s === null ? undefined : app().hosts.find((h) => h.key === s.hostKey);

        return (
          s !== null &&
          s.entry.session.state !== "in-terminal" &&
          s.entry.session.state !== "archived" &&
          (host?.status.capabilities.includes("session.terminal-handoff") ?? false)
        );
      },
    },
    "workspace.add": {
      // The ⌘O dialog, on the selected Host; any Host can be picked in it.
      run: () => actions.openFolder(navigation.current().hostKey),
      enabled: () => app().hosts.length > 0 && mayDispatchKind("RegisterWorkspace"),
    },
    "tab.close": { run: () => window.close() },
    "window.close": { run: () => window.close() },
    "editor.toggleInlineDiagnostics": {
      run: () =>
        setSessionPrefs({
          editorInlineDiagnostics: !settingsStore.getState().sessions.editorInlineDiagnostics,
        }),
      enabled: () => hasClientCapability("editor"),
    },
    "editor.toggleInlineBlame": {
      run: () =>
        setSessionPrefs({
          editorInlineBlame: !settingsStore.getState().sessions.editorInlineBlame,
        }),
      enabled: () => hasClientCapability("editor"),
    },
    "theme.toggle": {
      run: () => void polaris().request("settings.setTheme", { theme: dark() ? "light" : "dark" }),
    },
  };
};
