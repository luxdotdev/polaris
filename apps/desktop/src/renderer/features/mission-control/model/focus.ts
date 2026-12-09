/**
 * Focus rules (ADR 0141): hover takes focus only after the pointer moves, so rows that open,
 * scroll or update under a still pointer never steal focus from the keyboard.
 */

export interface FocusState {
  readonly focusedId: string | null;
  /** False until the pointer moves after the list opened or scrolled under it. */
  readonly pointerMoved: boolean;
}

export const INITIAL_FOCUS: FocusState = { focusedId: null, pointerMoved: false };

export type FocusEvent =
  | { readonly type: "pointer-move" }
  | { readonly type: "hover"; readonly id: string }
  | { readonly type: "key"; readonly id: string }
  /** The list scrolled under the pointer (by keys or by the wheel). */
  | { readonly type: "scroll" }
  | { readonly type: "items-changed"; readonly ids: ReadonlyArray<string> };

const still = (state: FocusState): FocusState =>
  state.pointerMoved ? { ...state, pointerMoved: false } : state;

export const nextFocus = (state: FocusState, event: FocusEvent): FocusState => {
  switch (event.type) {
    case "pointer-move":
      return state.pointerMoved ? state : { ...state, pointerMoved: true };
    case "hover":
      return state.pointerMoved ? { ...state, focusedId: event.id } : state;
    case "key":
      return { focusedId: event.id, pointerMoved: false };
    case "scroll":
      return still(state);
    case "items-changed": {
      const kept = state.focusedId !== null && event.ids.includes(state.focusedId);

      return { focusedId: kept ? state.focusedId : (event.ids[0] ?? null), pointerMoved: false };
    }
  }
};
