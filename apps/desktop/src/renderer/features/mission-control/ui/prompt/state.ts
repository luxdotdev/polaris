/**
 * The prompt's state: the text, a prefix's scope chip, or the Lead it drilled into, with that
 * drill-in's folds and Round steppers. Pure, so the keys' outcomes are tested without a DOM.
 */
import type { ConstellationId, SessionId } from "@polaris/protocol";
import { prefixOf, type Scope } from "./prefix.ts";

/** The Lead Tab looked inside. */
export interface DrillTarget {
  readonly hostKey: string;
  readonly constellationId: ConstellationId;
  readonly sessionId: SessionId;
  readonly title: string;
  /** The Lead row's focus id, focused again on leaving. */
  readonly rowId: string;
}

export interface PromptState {
  readonly text: string;
  readonly scope: Scope | null;
  readonly drill: DrillTarget | null;
  /** Groups and parents opened (true) or folded (false) inside the drill-in. */
  readonly folds: ReadonlyMap<string, boolean>;
  /** The Round each Loop's stepper shows inside the drill-in. */
  readonly rounds: ReadonlyMap<string, number>;
  /** The drilled-into Constellation left: its chip dropped, the list says so until typing. */
  readonly gone: boolean;
}

export const INITIAL_PROMPT: PromptState = {
  text: "",
  scope: null,
  drill: null,
  folds: new Map(),
  rounds: new Map(),
  gone: false,
};

export type PromptEvent =
  /** The field's new value. */
  | { readonly type: "input"; readonly value: string }
  | { readonly type: "drill"; readonly target: DrillTarget }
  /** ⌫ on an empty field, ⇧Tab or Esc: one level out (the chip, then the drill-in). */
  | { readonly type: "back" }
  | { readonly type: "toggle"; readonly fold: string; readonly open: boolean }
  | { readonly type: "round"; readonly loop: string; readonly round: number }
  /** The drilled-into Constellation is no longer in the store. */
  | { readonly type: "gone" };

/** Whether `back` has anything to leave; Esc closes the card otherwise. */
export const canGoBack = (state: PromptState) => state.scope !== null || state.drill !== null;

const input = (state: PromptState, value: string): PromptState => {
  // A prefix only counts as the first thing typed into a plain prompt.
  const prefix = state.scope === null && state.drill === null && state.text === "" ? value : "";
  const scope = prefixOf(prefix.charAt(0));

  if (scope !== null) return { ...state, scope: scope.scope, text: value.slice(1), gone: false };

  return { ...state, text: value, gone: false };
};

export const nextPrompt = (state: PromptState, event: PromptEvent): PromptState => {
  switch (event.type) {
    case "input":
      return input(state, event.value);
    case "drill":
      return { ...INITIAL_PROMPT, drill: event.target };
    case "back":
      if (state.scope !== null) return { ...state, scope: null, text: "" };

      return state.drill === null ? state : INITIAL_PROMPT;
    case "toggle":
      return { ...state, folds: new Map(state.folds).set(event.fold, event.open) };
    case "round":
      return { ...state, rounds: new Map(state.rounds).set(event.loop, event.round) };
    case "gone":
      return state.drill === null ? state : { ...INITIAL_PROMPT, gone: true };
  }
};

/** Whether the list says the Constellation is gone: it just left (`found` false) or did earlier. */
export const drillGone = (state: PromptState, found: boolean): boolean =>
  state.gone || (state.drill !== null && !found);
