/** The prompt's hooks: the drill-in's tree from the store, carrying a Task out, and ⌘ held. */
import type { SessionId } from "@polaris/protocol";
import { useEffect, useMemo, useState } from "react";
import { modKey } from "../../../../../shared/chord.ts";
import { openSessionReview } from "../../../../routes/review.ts";
import { useApp, useShellActions } from "../../../../shell/hooks.ts";
import { hostKeyOf } from "../../../../store/store.ts";
import { useAllConstellations } from "../../../constellation/hooks.ts";
import { showLeadTab } from "../../../constellation/leadTab.ts";
import type { TaskRow } from "../../../constellation/model/index.ts";
import { type LeadUi, leadKey, patchLeadUi } from "../../../constellation/state.ts";
import { type DrillIn, drillIn, NO_SESSIONS } from "../../constellation/index.ts";
import { drillIds } from "./drill.ts";
import type { PromptState } from "./state.ts";

export interface DrillView extends DrillIn {
  readonly focusIds: ReadonlyArray<string>;
}

/** The drilled-into Lead's rail; null when not drilled in or once its Constellation is gone. */
export const useDrill = (state: PromptState): DrillView | null => {
  const { text, folds, rounds } = state;
  const drill = state.drill?.kind === "lead" ? state.drill : null;
  const constellations = useAllConstellations();
  const sessions = useApp((s) => (drill === null ? null : s.hostModels[drill.hostKey]?.sessions));

  return useMemo(() => {
    if (drill === null) return null;

    const view = constellations[drill.hostKey]?.find(
      (c) => c.constellation.id === drill.constellationId
    );

    if (view === undefined) return null;
    const tree = drillIn(view, sessions ?? NO_SESSIONS, { query: text, folds, rounds });

    return { ...tree, focusIds: drillIds(tree.rows) };
  }, [drill, constellations, sessions, text, folds, rounds]);
};

export interface TaskOpener {
  /** ↵ on a Task: its worker's Turns in Review, or the Constellation tab when it has none. */
  readonly open: (row: TaskRow) => void;
  /** The Lead's Constellation tab with the Task focused, a review form open when asked. */
  readonly inTab: (row: TaskRow | null, review?: "accept" | "send-back") => void;
}

export const useTaskOpener = (
  target: { readonly hostKey: string; readonly sessionId: SessionId } | null,
  close: () => void
): TaskOpener => {
  const actions = useShellActions();
  const hosts = useApp((s) => s.hosts);

  const inTab = (row: TaskRow | null, review?: "accept" | "send-back") => {
    if (target === null) return;
    close();
    actions.selectSession({ hostKey: target.hostKey, sessionId: target.sessionId });
    showLeadTab(target.hostKey, target.sessionId, "constellation");

    if (row === null) return;
    const attemptId = row.attempt?.id;

    const patch: Partial<LeadUi> = {
      focus: { kind: "task", taskId: row.task.id },
      selected: row.key,
    };

    if (review !== undefined && attemptId !== undefined)
      Object.assign(patch, { review: { attemptId, mode: review } });

    patchLeadUi(leadKey(target.hostKey, target.sessionId), () => patch);
  };

  const open = (row: TaskRow) => {
    const attempt = row.attempt;
    const host = attempt === null ? null : hostKeyOf(hosts, attempt.hostId);

    if (attempt === null || host === null) {
      inTab(row);

      return;
    }

    close();
    actions.selectSession({ hostKey: host, sessionId: attempt.sessionId });
    openSessionReview(actions, host, attempt.sessionId);
  };

  return { open, inTab };
};

/** True while the mod key (⌘ on macOS) is held, so rows show their ⌘1–9 numbers. */
export const useModHeld = (): boolean => {
  const [held, setHeld] = useState(false);

  useEffect(() => {
    const update = (event: KeyboardEvent) => setHeld(modKey(event));
    const release = () => setHeld(false);

    window.addEventListener("keydown", update);
    window.addEventListener("keyup", update);
    window.addEventListener("blur", release);

    return () => {
      window.removeEventListener("keydown", update);
      window.removeEventListener("keyup", update);
      window.removeEventListener("blur", release);
    };
  }, []);

  return held;
};
