/**
 * The card's keys and focus around the prompt: prefixes and the drill-in from `state.ts`, the
 * prompt's own keys from `keys.ts`, then ↑↓ ↵ (and ←→ inside a Lead) on the list.
 */
import type { ConstellationId } from "@polaris/protocol";
import { type Dispatch, type KeyboardEvent, useEffect, useRef } from "react";
import { modKey } from "../../../../../shared/chord.ts";
import { overlayEscape } from "../../../../routes/keyboard.ts";
import type { RailRow, TaskRow } from "../../../constellation/model/index.ts";
import type { RowHandlers } from "../../../constellation/ui/rows.tsx";
import type { FocusEvent } from "../../model/focus.ts";
import type { Row } from "../rows.ts";
import {
  type DrillAction,
  drillArrow,
  drillEnter,
  drillFocus,
  type DrillRow,
  isDrillRow,
} from "./drill.ts";
import { type DrillView, useDrill, useTaskOpener } from "./hooks.ts";
import { drillTargetOf, type PromptAction, type PromptKey, promptKey } from "./keys.ts";
import {
  canGoBack,
  type DrillKind,
  drillGone,
  type PromptEvent,
  type PromptState,
} from "./state.ts";

export interface ControlContext {
  readonly prompt: PromptState;
  readonly dispatchPrompt: Dispatch<PromptEvent>;
  /** The list's rows outside a drill-in. */
  readonly rows: ReadonlyArray<Row>;
  readonly focusedId: string | null;
  readonly dispatchFocus: Dispatch<FocusEvent>;
  readonly open: (row: Row, review: boolean) => void;
  readonly close: () => void;
  /** Whether the session or Workspace drilled into is still in the store. */
  readonly insideFound: boolean;
  /** ⌘↵ for the preview's primary action (Answer, Approve); true when it took the key. */
  readonly primary?: () => boolean;
}

/** The drill-in's focused Task, for the preview (V's `task` prop). */
export interface FocusedTask {
  readonly hostKey: string;
  readonly constellationId: ConstellationId;
  readonly taskId: string;
}

export interface Control {
  readonly drill: DrillView | null;
  /** What was drilled into left: the list says so and no row takes ↵. */
  readonly gone: DrillKind | null;
  /** The focus ids in key order: the drill-in's rows, or the list's. */
  readonly focusIds: ReadonlyArray<string>;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly pick: (row: DrillRow) => void;
  readonly focusedTask: FocusedTask | null;
  /** Tab's drill-in from elsewhere (the Lead preview's "Tasks tab"). */
  readonly drillInto: (row: Row) => void;
  /** One level out: the chip, then the drill-in (Esc reaches it through `overlayEscape`). */
  readonly onBack: () => void;
  readonly handlers: RowHandlers;
}

const keyOf = (event: KeyboardEvent<HTMLInputElement>): PromptKey => {
  const mod = modKey(event);

  return {
    key: event.key,
    mod,
    ctrl: event.ctrlKey && !mod,
    shift: event.shiftKey,
    alt: event.altKey,
    composing: event.nativeEvent.isComposing,
  };
};

const foldKeyOf = (row: RailRow) => {
  if (row.kind === "group") return row.group;

  return row.kind === "parent" ? row.fold : null;
};

const isOpen = (row: RailRow) => (row.kind === "group" || row.kind === "parent") && row.open;

/** ↑↓ move one row and stop at the ends, as `stepFocus` does over the list's rows. */
const step = (ids: ReadonlyArray<string>, focusedId: string | null, delta: 1 | -1) => {
  if (ids.length === 0) return null;
  const at = ids.indexOf(focusedId ?? "");

  if (at === -1) return ids[0] ?? null;

  return ids[Math.min(ids.length - 1, Math.max(0, at + delta))] ?? null;
};

/** Focus a drill-in lands on once its rows exist, and the Lead row it returns to. */
const usePendingFocus = (ids: ReadonlyArray<string>, dispatchFocus: Dispatch<FocusEvent>) => {
  const pending = useRef<{ readonly id: string | null; readonly task: string | null } | null>(null);
  const joined = ids.join("\u0001");

  useEffect(() => {
    const list = joined === "" ? [] : joined.split("\u0001");
    const wanted = pending.current;

    pending.current = null;
    dispatchFocus({ type: "items-changed", ids: list });

    if (wanted === null) return;
    const id = wanted.id ?? drillFocus(list, wanted.task);

    if (id !== null && list.includes(id)) dispatchFocus({ type: "key", id });
  }, [joined, dispatchFocus]);

  return (wanted: { readonly id: string | null; readonly task: string | null }) => {
    pending.current = wanted;
  };
};

export const useControl = (context: ControlContext): Control => {
  const { prompt, dispatchPrompt, rows, focusedId, dispatchFocus, open, close } = context;
  const drill = useDrill(prompt);
  const lead = prompt.drill?.kind === "lead" ? prompt.drill : null;
  const gone = drillGone(prompt, lead === null ? context.insideFound : drill !== null);
  const opener = useTaskOpener(lead, close);
  const focusIds = gone !== null ? [] : (drill?.focusIds ?? rows.map((row) => row.id));
  const stale = gone !== null && prompt.drill !== null;

  useEffect(() => {
    if (stale) dispatchPrompt({ type: "gone" });
  }, [stale, dispatchPrompt]);
  const expectFocus = usePendingFocus(focusIds, dispatchFocus);
  const focusedRow = rows.find((row) => row.id === focusedId) ?? null;

  const focusedDrill =
    drill?.rows.find((row): row is DrillRow => row.key === focusedId && isDrillRow(row)) ?? null;

  const apply = (action: DrillAction) => {
    if (action.kind === "toggle") dispatchPrompt({ type: "toggle", ...action });
    else if (action.kind === "select") dispatchFocus({ type: "key", id: action.key });
    else opener.open(action.row);
  };

  const pick = (row: DrillRow) => {
    dispatchFocus({ type: "key", id: row.key });
    apply(drillEnter(row));
  };

  const openNth = (index: number) => {
    const id = focusIds[index];

    if (id === undefined) return;

    if (drill === null) {
      const row = rows.find((r) => r.id === id);

      if (row !== undefined) open(row, false);

      return;
    }

    const row = drill.rows.find((r): r is DrillRow => r.key === id && isDrillRow(r));

    if (row !== undefined) pick(row);
  };

  const run = (action: PromptAction) => {
    switch (action.kind) {
      case "drill":
        expectFocus({ id: null, task: action.taskId });
        dispatchPrompt({ type: "drill", target: action.target });

        return;
      case "back":
        if (prompt.scope === null && prompt.drill !== null)
          expectFocus({ id: prompt.drill.rowId, task: null });
        dispatchPrompt({ type: "back" });

        return;
      case "move": {
        const id = step(focusIds, focusedId, action.delta);

        if (id !== null) dispatchFocus({ type: "key", id });

        return;
      }

      case "nth":
        openNth(action.index);

        return;
      case "stay":
    }
  };

  /** ↵ opens the focused row; ⌘↵ goes to the preview's primary action first. */
  const enter = (mod: boolean) => {
    if (mod && context.primary?.() === true) return;

    if (gone !== null) return;

    if (drill === null) {
      if (focusedRow !== null) open(focusedRow, mod);
    } else if (focusedDrill !== null) apply(drillEnter(focusedDrill));
  };

  const listKey = (event: KeyboardEvent<HTMLInputElement>): boolean => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      enter(modKey(event));

      return true;
    }

    const arrow = event.key === "ArrowLeft" || event.key === "ArrowRight" ? event.key : null;

    if (arrow === null || drill === null || focusedDrill === null || prompt.text !== "")
      return false;
    const action = drillArrow(drill.rows, focusedDrill, arrow);

    if (action !== null) apply(action);

    return true;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const action = promptKey(keyOf(event), prompt, focusedRow);

    if (action !== null) {
      event.preventDefault();
      run(action);

      return;
    }

    if (listKey(event)) event.preventDefault();
  };

  const toTab = (row: TaskRow) => opener.inTab(row);

  const handlers: RowHandlers = {
    onToggleGroup: (fold) => {
      const row = drill?.rows.find((r) => foldKeyOf(r) === fold);

      dispatchPrompt({ type: "toggle", fold, open: !(row !== undefined && isOpen(row)) });
    },
    onRound: (loop, round) => dispatchPrompt({ type: "round", loop, round }),
    onLoop: () => opener.inTab(null),
    endConfirm: null,
    onConfirmEnd: () => opener.inTab(null),
    onFocus: toTab,
    onReview: (row, mode) => opener.inTab(row, mode),
    onApprove: toTab,
    onRetrySetup: toTab,
    onStartWorker: toTab,
    onProposal: () => opener.inTab(null),
    onHandover: () => opener.inTab(null),
    menu: () => null,
  };

  const focusedTask =
    lead === null || focusedDrill?.kind !== "task"
      ? null
      : {
          hostKey: lead.hostKey,
          constellationId: lead.constellationId,
          taskId: focusedDrill.task.id,
        };

  const drillInto = (row: Row) => {
    const target = drillTargetOf(row);

    if (target !== null) run({ kind: "drill", target, taskId: row.worker?.taskId ?? null });
  };

  const back = () => run({ kind: "back" });

  // Esc reaches the shell's capture listener before the dialog: back out a level there first.
  useEffect(() => {
    overlayEscape.back = () => {
      if (!canGoBack(prompt)) return false;
      back();

      return true;
    };

    return () => {
      overlayEscape.back = null;
    };
  });

  return {
    drill: gone === null ? drill : null,
    gone,
    focusIds,
    onKeyDown,
    pick,
    focusedTask,
    drillInto,
    onBack: back,
    handlers,
  };
};
