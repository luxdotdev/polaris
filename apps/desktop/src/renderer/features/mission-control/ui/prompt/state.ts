/**
 * The prompt's state: the text, a prefix's scope chip, or the row it drilled into (a Lead, a
 * session or a Workspace), with a Lead's folds and Round steppers. Pure, so the keys' outcomes
 * are tested without a DOM.
 */
import type { ConstellationId, SessionId, WorkspaceId } from "@polaris/protocol";
import { prefixOf, type Scope } from "./prefix.ts";

interface TargetBase {
  readonly hostKey: string;
  readonly title: string;
  /** The row's focus id, focused again on leaving. */
  readonly rowId: string;
}

export interface LeadTarget extends TargetBase {
  readonly kind: "lead";
  readonly constellationId: ConstellationId;
  readonly sessionId: SessionId;
}

export interface SessionTarget extends TargetBase {
  readonly kind: "session";
  readonly sessionId: SessionId;
}

export interface WorkspaceTarget extends TargetBase {
  readonly kind: "workspace";
  readonly workspaceId: WorkspaceId;
}

/** What Tab looked inside. */
export type DrillTarget = LeadTarget | SessionTarget | WorkspaceTarget;

export type DrillKind = DrillTarget["kind"];

export interface PromptState {
  readonly text: string;
  readonly scope: Scope | null;
  readonly drill: DrillTarget | null;
  /** The prompt Tab was pressed in, restored on leaving: its query, or the level above. */
  readonly from: PromptState | null;
  /** Groups and parents opened (true) or folded (false) inside the drill-in. */
  readonly folds: ReadonlyMap<string, boolean>;
  /** The Round each Loop's stepper shows inside the drill-in. */
  readonly rounds: ReadonlyMap<string, number>;
  /** What was drilled into left the store: its chip dropped, the list says so until typing. */
  readonly gone: DrillKind | null;
}

export const INITIAL_PROMPT: PromptState = {
  text: "",
  scope: null,
  drill: null,
  from: null,
  folds: new Map(),
  rounds: new Map(),
  gone: null,
};

export type PromptEvent =
  /** The field's new value. */
  | { readonly type: "input"; readonly value: string }
  | { readonly type: "drill"; readonly target: DrillTarget }
  /** ⌫ on an empty field, ⇧Tab or Esc: one level out (the chip, then the drill-in). */
  | { readonly type: "back" }
  | { readonly type: "toggle"; readonly fold: string; readonly open: boolean }
  | { readonly type: "round"; readonly loop: string; readonly round: number }
  /** What was drilled into is no longer in the store. */
  | { readonly type: "gone" };

/** Whether `back` has anything to leave; Esc closes the card otherwise. */
export const canGoBack = (state: PromptState) => state.scope !== null || state.drill !== null;

const input = (state: PromptState, value: string): PromptState => {
  // A prefix only counts as the first thing typed into a plain prompt.
  const prefix = state.scope === null && state.drill === null && state.text === "" ? value : "";
  const scope = prefixOf(prefix.charAt(0));

  if (scope !== null) return { ...state, scope: scope.scope, text: value.slice(1), gone: null };

  return { ...state, text: value, gone: null };
};

export const nextPrompt = (state: PromptState, event: PromptEvent): PromptState => {
  switch (event.type) {
    case "input":
      return input(state, event.value);
    case "drill":
      return { ...INITIAL_PROMPT, drill: event.target, from: state };
    case "back":
      if (state.scope !== null) return { ...state, scope: null, text: "" };

      return state.drill === null ? state : (state.from ?? INITIAL_PROMPT);
    case "toggle":
      return { ...state, folds: new Map(state.folds).set(event.fold, event.open) };
    case "round":
      return { ...state, rounds: new Map(state.rounds).set(event.loop, event.round) };
    case "gone":
      return state.drill === null ? state : { ...INITIAL_PROMPT, gone: state.drill.kind };
  }
};

/** What the list says is gone: it just left (`found` false) or did earlier; null when nothing is. */
export const drillGone = (state: PromptState, found: boolean): DrillKind | null =>
  state.drill !== null && !found ? state.drill.kind : state.gone;

/** The rows drilled into, outermost first: the breadcrumb. */
export const drillPath = (state: PromptState): ReadonlyArray<DrillTarget> =>
  state.drill === null ? [] : [...(state.from === null ? [] : drillPath(state.from)), state.drill];
