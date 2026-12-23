/**
 * What the shell shows (15-11): the stage, from the resolved selection, and the one shell
 * overlay. Every place that picks the body, the session pane or "the session on screen" reads
 * `stageOf`, so Settings, a mode's view, a shared session and the panes can't disagree.
 */
import type { SessionId, WorkspaceId } from "@polaris/protocol";
import { Data } from "effect";
import type { Route } from "../../shared/api.ts";
import type { Pane, Selection, SettingsRoute } from "./selection.ts";

/** A view of its own in the body: every mode but Orchestrate and Review. */
export type ModeView = Exclude<Route, "orchestrate" | "review">;

export type Stage = Data.TaggedEnum<{
  /** Settings replaces the three zones, over any of the others. */
  Settings: { readonly route: SettingsRoute };
  Review: Record<never, never>;
  View: { readonly mode: ModeView };
  /** Another person's session, in place of your own; your Host and Workspace stay chosen. */
  Shared: { readonly hostKey: string; readonly sessionId: SessionId };
  /** No Workspace here: the setup; `pending` is the page waiting for one (onboarding's home). */
  Setup: {
    readonly hostKey: string | null;
    readonly pending: Exclude<Pane, "session"> | null;
  };
  NewSession: { readonly hostKey: string; readonly workspaceId: WorkspaceId };
  NewSchedule: { readonly hostKey: string; readonly workspaceId: WorkspaceId };
  NoSession: { readonly hostKey: string; readonly workspaceId: WorkspaceId };
  Session: {
    readonly hostKey: string;
    readonly workspaceId: WorkspaceId;
    readonly sessionId: SessionId;
  };
}>;

export const Stage = Data.taggedEnum<Stage>();

export type StageInput = Pick<
  Selection,
  "mode" | "settings" | "shared" | "pane" | "hostKey" | "workspaceId" | "sessionId"
>;

const inOrchestrate = (input: StageInput): Stage => {
  const { shared, pane, hostKey, workspaceId, sessionId } = input;

  // A page asked for after a shared session replaces it, as `resolveSelection` does.
  if (shared !== null && pane === "session") return Stage.Shared(shared);

  if (hostKey === null || workspaceId === null)
    return Stage.Setup({ hostKey, pending: pane === "session" ? null : pane });

  if (pane === "new-session") return Stage.NewSession({ hostKey, workspaceId });

  if (pane === "new-schedule") return Stage.NewSchedule({ hostKey, workspaceId });

  return sessionId === null
    ? Stage.NoSession({ hostKey, workspaceId })
    : Stage.Session({ hostKey, workspaceId, sessionId });
};

/** The stage: Settings over everything, then the mode, then Orchestrate's panes. */
export const stageOf = (input: StageInput): Stage => {
  if (input.settings !== null) return Stage.Settings({ route: input.settings });

  if (input.mode === "review") return Stage.Review();

  return input.mode === "orchestrate" ? inOrchestrate(input) : Stage.View({ mode: input.mode });
};

export interface ViewedSession {
  readonly hostKey: string;
  readonly sessionId: SessionId;
}

/** The session actually on screen: your own in its pane, or one shared with you. */
export const viewedOf = (stage: Stage): ViewedSession | null =>
  Stage.$match(stage, {
    Shared: ({ hostKey, sessionId }) => ({ hostKey, sessionId }),
    Session: ({ hostKey, sessionId }) => ({ hostKey, sessionId }),
    Settings: () => null,
    Review: () => null,
    View: () => null,
    Setup: () => null,
    NewSession: () => null,
    NewSchedule: () => null,
    NoSession: () => null,
  });

/** The shell's overlays (Mission Control, palette, shortcut help, ⌘O): at most one, by type. */
export type Overlay = Data.TaggedEnum<{
  None: Record<never, never>;
  Jump: Record<never, never>;
  /** The Command Palette, its field starting with `query` (Mission Control's `>` hands one over). */
  Palette: { readonly query: string };
  Help: Record<never, never>;
  /** The ⌘O dialog, on `hostKey`; null for the selected Host. */
  Folder: { readonly hostKey: string | null };
}>;

export const Overlay = Data.taggedEnum<Overlay>();

export const NO_OVERLAY: Overlay = Overlay.None();

/** New session is the page on stage, or the page the setup waits to fill: ⌘O then starts there. */
export const startsNewSession = (stage: Stage): boolean =>
  Stage.$is("NewSession")(stage) || (Stage.$is("Setup")(stage) && stage.pending === "new-session");
