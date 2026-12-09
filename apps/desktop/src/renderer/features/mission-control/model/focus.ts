/**
 * Focus rules: hover takes focus only after the pointer moves (ADR 0141). Owned by S
 * (ENG-1357); stubs.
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
  | { readonly type: "items-changed"; readonly ids: ReadonlyArray<string> };

export const nextFocus = (state: FocusState, _event: FocusEvent): FocusState => state;
