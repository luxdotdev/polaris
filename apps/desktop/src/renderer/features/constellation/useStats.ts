/**
 * `constellation.stats` on demand: asked when the popover opens or the completion card shows,
 * cached per graph revision (the Daemon caches per revision too). No polling. A new revision
 * keeps the last stats on show until its own arrive (02-9).
 */
import type { ConstellationId } from "@polaris/protocol";
import {
  askAgain,
  askAnswer,
  askFor,
  askStart,
  type AskState,
  isAsking,
} from "@polaris/view-state";
import { useEffect, useState } from "react";
import type { ConstellationStatsView, IpcError } from "../../../shared/api.ts";
import { type StatsView, statsViewOf } from "./model/statsView.ts";
import { askStats } from "./statsClient.ts";

interface StatsInput {
  readonly hostKey: string;
  readonly constellationId: ConstellationId;
  readonly revision: number;
}

/** Another revision of the same graph keeps the last stats on show; another graph starts empty. */
const sameSubject = (a: StatsInput, b: StatsInput) =>
  a.hostKey === b.hostKey && a.constellationId === b.constellationId;

const OPTIONS = { sameSubject };

export interface Stats {
  readonly view: StatsView;
  /** Asks again for this revision, keeping the last stats on show. */
  readonly retry: () => void;
}

export const useConstellationStats = (
  hostKey: string,
  constellationId: ConstellationId,
  revision: number,
  enabled: boolean
): Stats => {
  const input: StatsInput = { hostKey, constellationId, revision };

  const [state, setState] = useState<AskState<StatsInput, ConstellationStatsView, IpcError>>(() =>
    askStart(input)
  );

  const current = askFor(state, input, OPTIONS);
  const asking = isAsking(current, input, OPTIONS);
  const { attempt } = current.ask;

  useEffect(() => {
    // Closed, the last answer stays: reopening at the same revision shows it without asking.
    if (!enabled || !asking) return;
    const ask = { input: { hostKey, constellationId, revision }, attempt };
    let live = true;

    setState((s) => askFor(s, ask.input, OPTIONS));
    void askStats(ask.input.hostKey, ask.input.constellationId, ask.input.revision).then(
      (result) => {
        if (live) setState((s) => askAnswer(s, ask, result));
      }
    );

    return () => {
      live = false;
    };
  }, [enabled, asking, attempt, hostKey, constellationId, revision]);

  return {
    view: statsViewOf(current.feed),
    retry: () => setState((s) => askAgain(askFor(s, input, OPTIONS))),
  };
};
