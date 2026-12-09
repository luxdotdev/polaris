/**
 * Who is looking at a Constellation's tabs (ADR 0124): its Lead, or its Navigator, which steers
 * only by messaging the Lead. Without a provider the view is the Lead's.
 */
import type { ConstellationState } from "@polaris/protocol";
import { createContext, useContext } from "react";
import { type Allowed, allowedFor, type ViewerRole } from "../model/index.ts";

export interface Viewer {
  readonly role: ViewerRole;
  /** The session whose Output shows the tabs. */
  readonly sessionId: string;
}

export const ViewerContext = createContext<Viewer | null>(null);

export const useViewer = (): Viewer | null => useContext(ViewerContext);

/** What this view may do on a Constellation in `state`; the Lead's when there's no provider. */
export const useAllowed = (state: ConstellationState): Allowed =>
  allowedFor(useContext(ViewerContext)?.role, state);

/** Whether Lead-only controls show: a Navigator's view hides them. */
export const useActsAsLead = (): boolean => useContext(ViewerContext)?.role !== "navigator";
