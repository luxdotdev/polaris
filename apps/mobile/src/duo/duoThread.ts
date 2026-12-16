/**
 * What DuoShell shares with the screens under it: what the thread takes from the Duo, and how a
 * constellation screen names its Lead's thread. Apart from DuoShell, so screens import no shell.
 */
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { ThreadFocus } from "../thread/Row.tsx";
import type { LeadThread } from "./arrangement.ts";

/** What the thread route takes from the Duo; all absent with one pane. */
export interface DuoThread {
  readonly onFocus?: (focus: ThreadFocus) => void;
  readonly focusedKey?: string | null;
  readonly composerSlot?: "inline" | { readonly minHeight: number };
}

export const DuoThreadContext = createContext<DuoThread>({});

export const useDuoThread = (): DuoThread => useContext(DuoThreadContext);

type AnnounceLead = (lead: LeadThread) => () => void;

export const LeadsContext = createContext<AnnounceLead>(() => () => undefined);

/** A constellation screen names its Lead's agent session while mounted, so the Duo arranges it. */
export const useLeadThread = (hostId: string, constellationId: string, sessionId: string): void => {
  const announce = useContext(LeadsContext);

  useEffect(() => {
    const leave = announce({ hostId, constellationId, sessionId });

    return leave;
  }, [announce, hostId, constellationId, sessionId]);
};

/** The Lead threads the mounted constellation screens named, and how they name one. */
export const useLeads = () => {
  const [leads, setLeads] = useState<ReadonlyArray<LeadThread>>([]);

  const announce = useCallback<AnnounceLead>((lead) => {
    setLeads((shown) => [...shown, lead]);

    return () => setLeads((shown) => shown.filter((other) => other !== lead));
  }, []);

  return { leads, announce };
};
