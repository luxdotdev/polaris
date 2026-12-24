/**
 * The prompt's own keys, before the list's ↵ and ←→: Tab into a row, ⇧Tab and ⌫ back out, ⌘1–9
 * to a row, ↑↓ and ⌃N/⌃P to move, none while an IME composes. Esc is `escapeGoesBack`'s. Pure.
 */
import { workspaceOf } from "../items.ts";
import type { Row } from "../rows.ts";
import { canGoBack, type DrillTarget, type PromptState } from "./state.ts";

export interface PromptKey {
  readonly key: string;
  /** ⌘ on macOS, Ctrl elsewhere. */
  readonly mod: boolean;
  /** The Control key itself, when it isn't the mod key. */
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  /** An IME is composing: its keys are the IME's. */
  readonly composing: boolean;
}

export type PromptAction =
  | { readonly kind: "drill"; readonly target: DrillTarget; readonly taskId: string | null }
  | { readonly kind: "back" }
  | { readonly kind: "move"; readonly delta: 1 | -1 }
  /** The nth row in key order, from 0. */
  | { readonly kind: "nth"; readonly index: number }
  /** Tab on a row with nothing inside: kept in the field, no focus change. */
  | { readonly kind: "stay" };

/**
 * What a focused row looks inside: its session or Workspace, or the Lead whose row it is, or
 * whose nested worker's. Null for a row with nothing inside.
 */
export const drillTargetOf = (row: Row | null): DrillTarget | null => {
  if (row === null) return null;
  const { item } = row;

  if (item.kind === "session") {
    const { hostKey, sessionId, title, id } = item;

    return { kind: "session", hostKey, sessionId, title, rowId: id };
  }

  if (item.kind === "place") {
    const { hostKey, title, id } = item;
    const workspaceId = workspaceOf(item);

    return hostKey === null || workspaceId === null
      ? null
      : { kind: "workspace", hostKey, workspaceId, title, rowId: id };
  }

  if (item.kind !== "lead") return null;

  return {
    kind: "lead",
    hostKey: item.hostKey,
    constellationId: item.constellationId,
    sessionId: item.sessionId,
    title: item.title,
    rowId: item.id,
  };
};

const tab = (event: PromptKey, state: PromptState, focused: Row | null): PromptAction => {
  if (event.shift) return canGoBack(state) ? { kind: "back" } : { kind: "stay" };
  // A Lead's Tasks are not list rows: `focused` is the row behind them.
  const target = state.drill?.kind === "lead" ? null : drillTargetOf(focused);

  if (target === null) return { kind: "stay" };

  return { kind: "drill", target, taskId: focused?.worker?.taskId ?? null };
};

const DIGIT = /^[1-9]$/;

export const promptKey = (
  event: PromptKey,
  state: PromptState,
  focused: Row | null
): PromptAction | null => {
  if (event.composing) return null;

  if (event.key === "Tab" && !event.mod && !event.alt) return tab(event, state, focused);

  if (event.key === "Backspace" && state.text === "" && !event.mod && canGoBack(state))
    return { kind: "back" };

  if (event.mod && !event.shift && !event.alt && DIGIT.test(event.key))
    return { kind: "nth", index: Number(event.key) - 1 };

  if (event.ctrl && !event.mod && !event.alt && (event.key === "n" || event.key === "p"))
    return { kind: "move", delta: event.key === "n" ? 1 : -1 };

  if (event.key === "ArrowDown" || event.key === "ArrowUp")
    return { kind: "move", delta: event.key === "ArrowDown" ? 1 : -1 };

  return null;
};

/** ⌘1–9's row ids: the first nine rows in key order. */
export const NUMBERED = 9;

export const numberOf = (ids: ReadonlyArray<string>, id: string): number | null => {
  const at = ids.indexOf(id);

  return at === -1 || at >= NUMBERED ? null : at + 1;
};

/** Esc, which the dialog sees first: true when it goes back a level rather than closing. */
export const escapeGoesBack = (state: PromptState, composing: boolean): boolean =>
  !composing && canGoBack(state);
