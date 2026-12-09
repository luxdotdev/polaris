/**
 * Frequent's ranking from this device's intentional visits (ADR 0140: Client state, never sent
 * to the Daemon), and the dwell signal that decides a visit was intentional. The same signal
 * marks a session seen: K sends `MarkSessionSeen` for each session visit it reports.
 */
import { Option, Schema } from "effect";

/** A visit counts once the place stayed in view this long. */
export const INTENTIONAL_VISIT_MS = 5000;

/** Visit times per item id, epoch ms, newest last. */
export interface VisitLog {
  readonly [id: string]: ReadonlyArray<number>;
}

export const EMPTY_VISITS: VisitLog = {};

/** Visits kept per id; older ones add little once decayed. */
export const VISITS_PER_ID = 20;

/** Ids kept in the log; the least recently visited go first. */
export const MAX_IDS = 200;

/** A visit's weight halves every week. */
export const HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000;

const lastVisit = (times: ReadonlyArray<number>) => times.at(-1) ?? Number.NEGATIVE_INFINITY;

export const recordVisit = (log: VisitLog, id: string, at: number): VisitLog => {
  const before = Object.hasOwn(log, id) ? (log[id] ?? []) : [];
  const times = [...before, at].toSorted((a, b) => a - b).slice(-VISITS_PER_ID);
  const next = { ...log, [id]: times } satisfies VisitLog;
  const ids = Object.keys(next);

  if (ids.length <= MAX_IDS) return next;

  const keep = new Set(
    ids.toSorted((a, b) => lastVisit(next[b] ?? []) - lastVisit(next[a] ?? [])).slice(0, MAX_IDS)
  );

  return Object.fromEntries(Object.entries(next).filter(([key]) => keep.has(key)));
};

/** Each visit weighs 1 now and half that a week on; ids with no weight are left out. */
export const frecencyScores = (log: VisitLog, now: number): ReadonlyMap<string, number> => {
  const scores = new Map<string, number>();

  for (const [id, times] of Object.entries(log)) {
    const score = times.reduce((sum, at) => sum + 2 ** (-Math.max(0, now - at) / HALF_LIFE_MS), 0);

    if (score > 0) scores.set(id, score);
  }

  return scores;
};

const VisitLogJson = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Array(Schema.Number))
);

/** Reads a stored log; anything unreadable is an empty log. */
export const decodeVisitLog = (stored: string | null): VisitLog =>
  stored === null
    ? EMPTY_VISITS
    : Option.getOrElse(Schema.decodeUnknownOption(VisitLogJson)(stored), () => EMPTY_VISITS);

export const encodeVisitLog = (log: VisitLog): string => JSON.stringify(log);

// ── Dwell: when a view becomes an intentional visit ─────────────────────────

export interface DwellState {
  /** The item in view; null when nothing is (window hidden, Mission Control open). */
  readonly id: string | null;
  readonly since: number;
  /** True once this stay was reported, so one stay is one visit. */
  readonly counted: boolean;
  /** While nothing is in view: the item last in view and whether its stay was reported. */
  readonly left?: { readonly id: string; readonly counted: boolean };
}

export const INITIAL_DWELL: DwellState = { id: null, since: 0, counted: false };

export type DwellEvent =
  | { readonly type: "view"; readonly id: string | null; readonly at: number }
  | { readonly type: "tick"; readonly at: number };

export interface DwellStep {
  readonly state: DwellState;
  /** The id that just became an intentional visit: record it, and mark a session seen. */
  readonly visit: string | null;
}

const settle = (state: DwellState, at: number): DwellStep =>
  state.id !== null && !state.counted && at - state.since >= INTENTIONAL_VISIT_MS
    ? { state: { ...state, counted: true }, visit: state.id }
    : { state, visit: null };

/**
 * Send `view(null)` when nothing is in view (Mission Control opens, the window hides) and
 * `view(id)` when an item is. Coming back to the item last in view continues its stay, so a
 * peek at Mission Control and Esc never counts a second visit.
 */
export const nextDwell = (state: DwellState, event: DwellEvent): DwellStep => {
  if (event.type === "tick" || event.id === state.id) return settle(state, event.at);

  // A stay that ran its full time counts even if its tick never came.
  const ended = settle(state, event.at);

  if (event.id === null) {
    const left =
      ended.state.id === null
        ? ended.state.left
        : { id: ended.state.id, counted: ended.state.counted };

    return {
      state:
        left === undefined
          ? { ...INITIAL_DWELL, since: event.at }
          : { ...INITIAL_DWELL, since: event.at, left },
      visit: ended.visit,
    };
  }

  const resumed = state.id === null && state.left?.id === event.id && state.left.counted;

  return { state: { id: event.id, since: event.at, counted: resumed }, visit: ended.visit };
};

/** When to send the next tick; null when no visit is pending. */
export const dwellDeadline = (state: DwellState): number | null =>
  state.id === null || state.counted ? null : state.since + INTENTIONAL_VISIT_MS;
