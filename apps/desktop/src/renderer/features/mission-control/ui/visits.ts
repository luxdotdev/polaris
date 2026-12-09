/**
 * This device's intentional visits (ADR 0140): the visit log behind Frequent and the Recent ids,
 * kept in localStorage, never sent to a Daemon. A visit to an Unseen session sends `MarkSessionSeen`.
 */
import type { Command, SessionId } from "@polaris/protocol";
import { Option, Schema } from "effect";
import { useEffect, useSyncExternalStore } from "react";
import { Commands } from "../../../commands.ts";
import { recentKey, type Selection } from "../../../routes/selection.ts";
import { useConnection } from "../../../shell/hooks.ts";
import type { AppState, AppStore } from "../../../store/store.ts";
import { dispatch } from "../../session/dispatch.ts";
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

/** Storage can be missing or unreadable; visits then last for this session only. */
const read = (key: string): string | null => {
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
};

const write = (key: string, value: string) => {
  try {
    storage()?.setItem(key, value);
  } catch {
    // Storage can be unavailable or full; the visits in memory still count.
  }
};

const load = (): Visits => {
  const recent = read(RECENT_KEY);

  return {
    log: decodeVisitLog(read(LOG_KEY)),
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
  write(LOG_KEY, encodeVisitLog(next.log));
  write(RECENT_KEY, JSON.stringify(next.recent));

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

export interface ViewedSession {
  readonly hostKey: string;
  readonly sessionId: SessionId;
}

/**
 * The session actually on screen, as routes/navigation.ts's `shown` reads it: none in Settings,
 * Review, Edit, the other views or New session; a session shared with you when one is open.
 */
export const viewedSession = (
  selection: Pick<Selection, "hostKey" | "sessionId" | "pane" | "settings" | "mode" | "shared">
): ViewedSession | null => {
  const { hostKey, sessionId, pane, settings, mode, shared } = selection;

  if (settings !== null || mode !== "orchestrate") return null;

  if (shared !== null) return shared;

  return pane === "session" && hostKey !== null && sessionId !== null
    ? { hostKey, sessionId }
    : null;
};

type SeenState = Pick<AppState, "hosts" | "sharedHosts" | "hostModels">;

/**
 * The `MarkSessionSeen` a visit sends: only for a session that is Unseen on a Host announcing
 * `session.unseen`. Older Hosts and seen sessions get nothing.
 */
export const seenCommand = (state: SeenState, viewed: ViewedSession): Command | null => {
  const host =
    state.hosts.find((h) => h.key === viewed.hostKey) ??
    state.sharedHosts.find((h) => h.key === viewed.hostKey);

  if (host?.status.capabilities.includes("session.unseen") !== true) return null;
  const entry = state.hostModels[viewed.hostKey]?.sessions.get(viewed.sessionId);

  if (entry?.unseenSince == null) return null;

  return Commands.MarkSessionSeen({ sessionId: viewed.sessionId });
};

export interface VisitTrackerDeps {
  /** The store as it is now; null before the app has one. */
  readonly state: () => SeenState | null;
  readonly send: (hostKey: string, command: Command) => void;
  readonly note: (id: string, at: number) => void;
  readonly schedule: (run: () => void, delayMs: number) => () => void;
  readonly now: () => number;
}

export interface VisitTracker {
  /** What is in view now: a session, or null (window hidden, Mission Control open). */
  readonly view: (viewed: ViewedSession | null, at: number) => void;
}

/** The dwell on the item in view; `nextDwell` alone decides what a visit is. */
export const createVisitTracker = (deps: VisitTrackerDeps): VisitTracker => {
  let dwell: DwellState = INITIAL_DWELL;
  let viewedSession: ViewedSession | null = null;
  let cancel: (() => void) | null = null;

  const markSeen = (viewed: ViewedSession) => {
    const state = deps.state();
    const command = state === null ? null : seenCommand(state, viewed);

    if (command !== null) deps.send(viewed.hostKey, command);
  };

  const settle = (event: DwellEvent) => {
    const step = nextDwell(dwell, event);

    dwell = step.state;

    if (step.visit !== null) {
      deps.note(step.visit, event.at);

      if (viewedSession !== null) markSeen(viewedSession);
    }

    cancel?.();
    const deadline = dwellDeadline(dwell);

    cancel =
      deadline === null
        ? null
        : deps.schedule(
            () => settle({ type: "tick", at: deps.now() }),
            Math.max(0, deadline - deps.now())
          );
  };

  return {
    view: (viewed, at) => {
      // The stay that ends is settled for the session it was on, before the next one starts.
      settle({
        type: "view",
        id: viewed === null ? null : recentKey("session", viewed.hostKey, viewed.sessionId),
        at,
      });

      if (viewed !== null) viewedSession = viewed;
    },
  };
};

let store: AppStore | null = null;

const tracker = createVisitTracker({
  state: () => store?.getState() ?? null,
  // A visit is not an action the user took: a refused mark stays quiet.
  send: (hostKey, command) => void dispatch(hostKey, command),
  note: (id, at) => noteRecent(id, at, true),
  schedule: (run, delayMs) => {
    const timer = setTimeout(run, delayMs);

    return () => clearTimeout(timer);
  },
  now: () => Date.now(),
});

/**
 * Runs the dwell timer on the session in view: once it stays ~5s it is a visit, so Frequent and
 * Recent take it and an Unseen session is marked seen on its Host. Nothing is in view while the
 * window is hidden or Mission Control is open.
 */
export const useVisitTracker = (viewed: ViewedSession | null, covered: boolean) => {
  const hostKey = viewed?.hostKey ?? null;
  const sessionId = viewed?.sessionId ?? null;
  const { store: appStore } = useConnection();

  useEffect(() => {
    store = appStore;
  }, [appStore]);

  useEffect(() => {
    const shown = covered || hostKey === null || sessionId === null ? null : { hostKey, sessionId };

    tracker.view(shown, Date.now());
  }, [hostKey, sessionId, covered]);
};

const subscribeVisibility = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);

  return () => document.removeEventListener("visibilitychange", listener);
};

/** The window is hidden or minimised: no visit counts and the rocket stops. */
export const useDocumentHidden = (): boolean =>
  useSyncExternalStore(subscribeVisibility, () => document.hidden);
