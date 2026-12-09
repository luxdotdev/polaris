/**
 * Constellation rows and the Lead summary: one row per Lead with its needs-you workers nested,
 * and the capped IN PLAY and GROUPS of the Lead preview. Owned by L; stubs.
 */
import type { SessionEntry } from "../../../store/hostModel.ts";
import type { ConstellationView } from "../../constellation/model/index.ts";
import type { LeadItem, LeadSummary } from "./types.ts";

/** The Lead's row; the workers' sessions only feed its nested needs-you rows. */
export const leadItem = (
  _hostKey: string,
  _view: ConstellationView,
  _sessions: ReadonlyMap<string, SessionEntry>
): LeadItem | null => null;

/** Sessions that are a Constellation's workers: never their own rows, nor counted in Working. */
export const workerSessionIds = (_views: ReadonlyArray<ConstellationView>): ReadonlySet<string> =>
  new Set();

export const EMPTY_LEAD_SUMMARY: LeadSummary = {
  progress: { total: 0, accepted: 0, byState: {}, needsYou: 0 },
  inPlay: [],
  inPlayOverflow: { "needs-you": 0, review: 0, blocked: 0, working: 0 },
  groups: [],
  groupsOverflow: { groups: 0, done: 0 },
  pendingQuestion: null,
};

export const leadSummary = (_view: ConstellationView): LeadSummary => EMPTY_LEAD_SUMMARY;
