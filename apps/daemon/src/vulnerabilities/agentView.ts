/**
 * Single agent projection choke point (ADR 0146): every agent read and command builds its visible
 * Workspace book here — `pairBook` for a running pair, `heldProjection` for everyone else
 * (including a Lead that is also a pair and an unfollowable Subagent chain) — replaying at most
 * once per `ReadModel` snapshot and folding committed events forward without a second replay.
 */
import type { EventEnvelope, SessionId, VulnerabilityId, WorkspaceId } from "@polaris/protocol";
import { Effect } from "effect";
import {
  applySeenEvents,
  type CrossBookAccess,
  crossBookAccess,
  type PairedSweeps,
  pairedSweeps,
  type PairingVisibility,
  pairingVisibility,
  type SeenEventEntry,
  visibilitySession,
} from "../constellation/sweeps/index.ts";
import type { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import {
  emptyBook,
  isVulnerabilityEvent,
  type VulnerabilityBook,
  workspaceOf,
} from "../store/vulnerabilities.ts";
import { type PairBook, projectPairBook, readVulnerabilityHistory } from "./pairBook.ts";
import { runningRoundVisibility } from "./seenBooks.ts";

export type AgentViewMode = "agent" | "lead";

interface CachedProjection {
  readonly visibility: PairingVisibility;
  readonly active: boolean;
  readonly all: VulnerabilityBook;
  readonly firstFingerprints: ReadonlyMap<VulnerabilityId, ReadonlyArray<string>>;
  readonly history: ReadonlyArray<SeenEventEntry>;
}

export interface AgentView extends CachedProjection {
  readonly cacheKey: string;
  readonly paired: PairedSweeps;
  readonly access: CrossBookAccess;
}

export type AgentViewCache = WeakMap<ReadModel, Map<string, CachedProjection>>;

export const createAgentViewCache = (): AgentViewCache => new WeakMap();

const EMPTY_FINGERPRINTS: ReadonlyMap<VulnerabilityId, ReadonlyArray<string>> = new Map();

const bookIn = (model: ReadModel, workspaceId: WorkspaceId): VulnerabilityBook =>
  model.vulnerabilities?.get(workspaceId) ?? emptyBook;

const putCache = (
  cache: AgentViewCache,
  model: ReadModel,
  key: string,
  entry: CachedProjection
) => {
  let entries = cache.get(model);

  if (entries === undefined) {
    entries = new Map();
    cache.set(model, entries);
  }

  entries.set(key, entry);
};

/**
 * Compute or reuse the caller's visible Workspace book at `model` (+ `staged`), replaying the
 * Workspace's Vulnerability history at most once per `ReadModel` snapshot.
 */
export const projectAgentView = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  cache: AgentViewCache,
  model: ReadModel,
  workspaceId: WorkspaceId,
  sessionId: SessionId,
  mode: AgentViewMode,
  staged: ReadonlyArray<EventEnvelope> = []
) {
  const storedAll = bookIn(model, workspaceId);
  const access = crossBookAccess(model, sessionId);
  const effectiveSession = visibilitySession(model, sessionId);

  // Reads and update stamps follow the pair above a Subagent; running its Sweep doesn't (V-401).
  // Confined with no pairing, its chain can't be followed while a Round runs: it runs none either.
  const above = pairedSweeps(model.constellations, effectiveSession);

  const paired = {
    ...above,
    under:
      pairingVisibility(model, sessionId).sides.length > 0 &&
      (above.pairing === null || effectiveSession !== sessionId),
  };

  const usePair = mode === "agent" && paired.visibility.sides.length > 0;
  const cacheKey = usePair ? `pair:${workspaceId}:${effectiveSession}` : `held:${workspaceId}`;

  if (staged.length === 0) {
    const cached = cache.get(model)?.get(cacheKey);

    if (cached !== undefined) return { ...cached, cacheKey, paired, access };
  }

  const visibility = usePair
    ? paired.visibility
    : runningRoundVisibility(model, workspaceId, storedAll);

  const entry: CachedProjection =
    visibility.sides.length === 0
      ? {
          visibility,
          active: false,
          all: storedAll,
          firstFingerprints: EMPTY_FINGERPRINTS,
          history: [],
        }
      : yield* Effect.map(
          readVulnerabilityHistory(store, storedAll, workspaceId, model.sequence, staged),
          (history) => {
            const projected = projectPairBook(visibility, storedAll, storedAll.sweeps, history);

            return {
              visibility,
              active: true,
              all: projected.book,
              firstFingerprints: projected.firstFingerprints,
              history,
            };
          }
        );

  if (staged.length === 0) putCache(cache, model, cacheKey, entry);

  return { ...entry, cacheKey, paired, access };
});

/**
 * Advance `preView` across the `envelopes` just committed into `nextModel` without replaying
 * history, and populate `cache` for `nextModel` so follow-up reads reuse it directly.
 */
export const advanceAgentView = (
  cache: AgentViewCache,
  preModel: ReadModel,
  preView: AgentView,
  nextModel: ReadModel,
  envelopes: ReadonlyArray<EventEnvelope>,
  workspaceId: WorkspaceId
): AgentView => {
  const nextStoredAll = bookIn(nextModel, workspaceId);

  const vulnEntries: ReadonlyArray<SeenEventEntry> = envelopes.flatMap(({ event, occurredAt }) =>
    isVulnerabilityEvent(event) && workspaceOf(event) === workspaceId ? [{ event, occurredAt }] : []
  );

  const nextAll = !preView.active
    ? nextStoredAll
    : applySeenEvents(
        preView.visibility,
        preView.all,
        nextStoredAll.sweeps,
        vulnEntries,
        preView.history
      );

  const nextFingerprints =
    preView.firstFingerprints.size === 0 || vulnEntries.length === 0
      ? preView.firstFingerprints
      : new Map([...preView.firstFingerprints].filter(([id]) => !nextAll.vulnerabilities.has(id)));

  const entry: CachedProjection = {
    visibility: preView.visibility,
    active: preView.active,
    all: nextAll,
    firstFingerprints: nextFingerprints,
    history: preView.active ? [...preView.history, ...vulnEntries] : [],
  };

  if (nextModel.sequence === preModel.sequence + envelopes.length)
    putCache(cache, nextModel, preView.cacheKey, entry);

  return { ...preView, ...entry };
};

/** The decider's `PairBook` for `scopedVisible`, or undefined when no running Round hides anything. */
export const scopedProjection = (
  view: AgentView,
  scopedStored: VulnerabilityBook,
  scopedVisible: VulnerabilityBook
): PairBook | undefined => {
  if (!view.active) return undefined;

  const firstFingerprints =
    view.firstFingerprints.size === 0
      ? EMPTY_FINGERPRINTS
      : new Map([...view.firstFingerprints].filter(([id]) => scopedStored.vulnerabilities.has(id)));

  return { book: scopedVisible, firstFingerprints };
};
