/**
 * The Command Completion popup's keys (ADR 0143, Keys): ↑ ↓ move, Tab or Enter insert
 * without running, Enter goes to the shell when the word already equals the selection,
 * Esc closes, and → and everything else stay with the shell.
 */

export type KeyAction =
  | { readonly kind: "pass" }
  | { readonly kind: "move"; readonly by: 1 | -1 }
  | { readonly kind: "accept" }
  /** Close the popup and let the key through to the shell. */
  | { readonly kind: "closeAndPass" }
  | { readonly kind: "close" };

export interface PopupKeyState {
  readonly open: boolean;
  /** The typed word already equals the selected suggestion. */
  readonly wordIsSelection: boolean;
  /** An accept request can be sent for the selection: the prompt announced the binding. */
  readonly canAccept: boolean;
}

export interface KeyLike {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
}

const PASS: KeyAction = { kind: "pass" };

const modified = (event: KeyLike) =>
  event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing;

/** Without an accept request to send, Tab and Enter go to the shell unchanged. */
const insertKey = (state: PopupKeyState, enter: boolean): KeyAction => {
  if (!state.canAccept) return { kind: "closeAndPass" };

  if (enter && state.wordIsSelection) return { kind: "closeAndPass" };

  return { kind: "accept" };
};

/** Which keys insert the selection: what the popup tells a screen reader. */
export type InsertKeys = "tabOrEnter" | "tab" | "none";

export const insertKeysOf = (state: PopupKeyState): InsertKeys => {
  if (insertKey(state, false).kind !== "accept") return "none";

  return insertKey(state, true).kind === "accept" ? "tabOrEnter" : "tab";
};

export const decideKey = (state: PopupKeyState, event: KeyLike): KeyAction => {
  if (!state.open || modified(event)) return PASS;

  switch (event.key) {
    case "ArrowDown":
      return { kind: "move", by: 1 };
    case "ArrowUp":
      return { kind: "move", by: -1 };
    case "Tab":
      return insertKey(state, false);
    case "Enter":
      return insertKey(state, true);
    case "Escape":
      return { kind: "close" };
    default:
      return PASS;
  }
};
