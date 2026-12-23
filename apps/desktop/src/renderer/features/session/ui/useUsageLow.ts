/**
 * The composer's usage-low notice: its closes, kept for the app's life across sessions, Models
 * and Hosts, and the clock its expiry and countdown read.
 */
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { SessionData } from "../../../store/plain.ts";
import { useConnectedProviders, usePlanEvidence, usePlanLimits } from "../../harness/index.ts";
import { sessionProviders } from "../model/sessionProvider.ts";
import {
  dismissUsage,
  liveDismissals,
  type HostReadings,
  type UsageDismissal,
  type UsageLow,
  type UsageLowInput,
  usageLow,
  usageMayRunLow,
} from "../model/usageLow.ts";

type View = Omit<UsageLowInput, "dismissed">;

const closes = createStore<{ readonly dismissed: ReadonlyArray<UsageDismissal> }>(() => ({
  dismissed: [],
}));

/** Closes the notice for `u` on `hostKey`. */
export const closeUsage = (u: UsageLow, hostKey: string) =>
  closes.setState((s) => ({ dismissed: dismissUsage(s.dismissed, u, hostKey) }));

/** Forgets the closes `view` shows reset or recovered; the rest stay, whatever their session. */
export const pruneUsageCloses = (view: HostReadings) => {
  const { dismissed } = closes.getState();
  const live = liveDismissals({ ...view, dismissed });

  if (live.length !== dismissed.length) closes.setState({ dismissed: live });
};

/** The notice `view` shows given the closes so far. */
export const shownUsage = (view: View, dismissed = closes.getState().dismissed) =>
  usageLow({ ...view, dismissed: liveDismissals({ ...view, dismissed }) });

/** Forgets every close (tests). */
export const resetUsageCloses = () => closes.setState({ dismissed: [] });

/** A minute clock, running only while `active` holds at the time it last read. */
const useClock = (active: (now: number) => boolean): number => {
  const [now, setNow] = useState(() => Date.now());
  const on = active(now);

  useEffect(() => {
    if (!on) return undefined;
    const tick = () => setNow(Date.now());
    // Catch up at once: the clock may have stood still since a reading arrived.
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 60_000);

    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [on]);

  return now;
};

/** The clock usage low reads: it runs only while some window `view` matches is low and unreset. */
export const useUsageClock = (view: Omit<View, "now">): number =>
  useClock((at) => usageMayRunLow({ ...view, now: at }));

export const useUsageLow = (hostKey: string, session: SessionData) => {
  const connectedProviders = useConnectedProviders(hostKey, session.harness);
  const limits = usePlanLimits(hostKey);
  const plans = usePlanEvidence(hostKey);
  const dismissed = useStore(closes, (s) => s.dismissed);

  const scope = {
    limits,
    plans,
    hostKey,
    harness: session.harness,
    model: session.model,
    providers: sessionProviders({
      harness: session.harness,
      model: session.model,
      connectedProviders,
    }),
  };

  const now = useUsageClock(scope);

  useEffect(() => {
    pruneUsageCloses({ limits, hostKey, now });
  }, [limits, hostKey, now]);

  return {
    low: shownUsage({ ...scope, now }, dismissed),
    now,
    dismiss: (low: UsageLow) => closeUsage(low, hostKey),
  };
};
