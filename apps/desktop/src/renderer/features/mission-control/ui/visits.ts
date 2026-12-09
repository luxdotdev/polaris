/**
 * This device's intentional visits (ADR 0140): the visit log behind Frequent and the Recent ids,
 * kept in localStorage, never sent to a Daemon. A visit to a session also marks it seen.
 */
import { MarkSessionSeen, type SessionId } from "@polaris/protocol";
import { Option, Schema } from "effect";
import { useEffect, useSyncExternalStore } from "react";
import { recentKey } from "../../../routes/selection.ts";
import {
  decodeVisitLog,
  dwellDeadline,
  type DwellEvent,
  type DwellState,
  encodeVisitLog,
  INITIAL_DWELL,
  nextDwell,
  recordVisit,
  type VisitLog,
} from "../model/frecency.ts";

const LOG_KEY = "polaris.missionControl.visits";

const RECENT_KEY = "polaris.missionControl.recent";

/** Recent's ids, newest first; more than its section shows, so a closed Host's rows can drop out. */
export const RECENT_KEPT = 20;

export interface Visits {
  readonly log: VisitLog;
  readonly recent: ReadonlyArray<string>;
}

const RecentJson = Schema.fromJsonString(Schema.Array(Schema.String));

const storage = (): Storage | null => (typeof localStorage === "undefined" ? null : localStorage);

const load = (): Visits => {
  const store = storage();
  const recent = store?.getItem(RECENT_KEY) ?? null;

  return {
    log: decodeVisitLog(store?.getItem(LOG_KEY) ?? null),
    recent:
      recent === null
        ? []
        : Option.getOrElse(Schema.decodeUnknownOption(RecentJson)(recent), () => []),
  };
};

let visits: Visits | null = null;

const listeners = new Set<() => void>();

const current = (): Visits => {
  visits ??= load();

  return visits;
};

const save = (next: Visits) => {
  visits = next;
  storage()?.setItem(LOG_KEY, encodeVisitLog(next.log));
  storage()?.setItem(RECENT_KEY, JSON.stringify(next.recent));

  for (const listener of listeners) listener();
};

/** Recent takes an id at once (opened from Mission Control); `log` also counts it for Frequent. */
export const noteRecent = (id: string, at: number, log = false) => {
  const { log: before, recent } = current();

  save({
    log: log ? recordVisit(before, id, at) : before,
    recent: [id, ...recent.filter((r) => r !== id)].slice(0, RECENT_KEPT),
  });
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => listeners.delete(listener);
};

export const useVisits = (): Visits => useSyncExternalStore(subscribe, current);

/**
 * Marks a session seen on its Host. `MarkSessionSeen` joins the Command union with U (ENG-1356);
 * until then this builds it and sends nothing.
 */
export const markSessionSeen = (_hostKey: string, sessionId: SessionId): MarkSessionSeen =>
  MarkSessionSeen.make({ sessionId });

export interface ViewedSession {
  readonly hostKey: string;
  readonly sessionId: SessionId;
}

/** The session in view's dwell, kept across renders; `nextDwell` alone decides what a visit is. */
let dwell: DwellState = INITIAL_DWELL;

let viewedSession: ViewedSession | null = null;

let timer: ReturnType<typeof setTimeout> | null = null;

const settle = (event: DwellEvent) => {
  const step = nextDwell(dwell, event);

  dwell = step.state;

  if (step.visit !== null) {
    noteRecent(step.visit, event.at, true);

    if (viewedSession !== null) markSessionSeen(viewedSession.hostKey, viewedSession.sessionId);
  }

  if (timer !== null) clearTimeout(timer);
  const deadline = dwellDeadline(dwell);

  timer =
    deadline === null
      ? null
      : setTimeout(
          () => settle({ type: "tick", at: Date.now() }),
          Math.max(0, deadline - Date.now())
        );
};

/**
 * Runs the dwell timer on the session in view: once it stays ~5s it is a visit, so Frequent and
 * Recent take it and it is marked seen. Nothing is in view while the window is hidden or
 * Mission Control is open.
 */
export const useVisitTracker = (viewed: ViewedSession | null, covered: boolean) => {
  const hostKey = viewed?.hostKey ?? null;
  const sessionId = viewed?.sessionId ?? null;

  useEffect(() => {
    const shown = covered || hostKey === null || sessionId === null ? null : { hostKey, sessionId };

    // The stay that ends is settled for the session it was on, before the next one starts.
    settle({
      type: "view",
      id: shown === null ? null : recentKey("session", shown.hostKey, shown.sessionId),
      at: Date.now(),
    });

    if (shown !== null) viewedSession = shown;
  }, [hostKey, sessionId, covered]);
};

const subscribeVisibility = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);

  return () => document.removeEventListener("visibilitychange", listener);
};

/** The window is hidden or minimised: no visit counts and the rocket stops. */
export const useDocumentHidden = (): boolean =>
  useSyncExternalStore(subscribeVisibility, () => document.hidden);
