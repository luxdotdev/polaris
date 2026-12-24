/**
 * React access to Constellations: the read model by Host or Lead, a worker's Attempt, the
 * facts the rail needs, and the focus. Shared with shellui through index.ts.
 */
import { isLeaderless, type SessionId } from "@polaris/protocol";
import { useMemo, useSyncExternalStore } from "react";
import { useApp, useConnection, useShellActions } from "../../shell/hooks.ts";
import { useNow } from "../../shell/useNow.ts";
import { type LoadHeld, NONE_HELD, receiptFrom, workerFactsFrom } from "./liveFacts.ts";
import { type AppState, hostKeyOf } from "../../store/store.ts";
import {
  type AttemptData,
  type ConstellationRecord,
  type ConstellationView,
  emptyConstellations,
  type Facts,
  NO_FACTS,
  type SetupFact,
  setupSources,
  setupsOf,
  type TaskData,
  type WorkerFacts,
  type Led,
  ledBy,
  navigatedBy,
  type ViewerRole,
  type ShownPick,
  shownOf,
} from "./model/index.ts";
import type { MessageAuthority } from "@polaris/protocol";
import { focusedTaskId } from "./model/focusView.ts";
import { draftAbout, type Focus, leadKey, patchLeadUi, useLeadUi, useSignals } from "./state.ts";

const NONE: ReadonlyArray<ConstellationRecord> = [];

const listOf = (state: AppState, hostKey: string) =>
  state.constellations[hostKey] ?? emptyConstellations;

/** Every Constellation on a Host, newest first. */
export const useConstellations = (hostKey: string | null): ReadonlyArray<ConstellationView> => {
  const model = useApp((s) => (hostKey === null ? emptyConstellations : listOf(s, hostKey)));

  return useMemo(
    () =>
      model.byId.size === 0
        ? NONE
        : [...model.byId.values()].toSorted((a, b) =>
            b.constellation.createdAt.localeCompare(a.constellation.createdAt)
          ),
    [model]
  );
};

/** Every Host's Constellations, for views across Hosts (Needs you, Review, Usage). */
export const useAllConstellations = (): Readonly<
  Record<string, ReadonlyArray<ConstellationView>>
> => {
  const all = useApp((s) => s.constellations);

  return useMemo(
    () =>
      Object.fromEntries(
        Object.entries(all).map(([key, model]) => [key, [...model.byId.values()]])
      ),
    [all]
  );
};

const leadRecord = (
  state: AppState,
  hostKey: string,
  leadSessionId: string,
  picked: ShownPick | null
): ConstellationRecord | null =>
  shownOf(ledRecords(state, hostKey, leadSessionId), picked)?.record ?? null;

/** Filters before it allocates: most callers are session rows that lead nothing. */
const ledRecords = (state: AppState, hostKey: string, leadSessionId: string) => {
  const mine: Array<Led & { readonly record: ConstellationRecord }> = [];

  for (const record of listOf(state, hostKey).byId.values()) {
    const c = record.constellation;

    if (c.leadSessionId === leadSessionId)
      mine.push({ id: c.id, leadSessionId, state: c.state, createdAt: c.createdAt, record });
  }

  return mine.length === 0 ? [] : ledBy(mine, leadSessionId);
};

/**
 * The Constellation this session's tab shows (its pick, else the running one, else the most
 * recent), with its event-only extras; null for sessions that lead none.
 */
export const useLeadConstellation = (
  hostKey: string,
  leadSessionId: string
): ConstellationRecord | null => {
  const picked = useLeadUi(leadKey(hostKey, leadSessionId)).shown;

  return useApp((s) => leadRecord(s, hostKey, leadSessionId, picked));
};

const navigatedRecords = (state: AppState, hostKey: string, sessionId: string) => {
  const sessions = state.hostModels[hostKey]?.sessions;

  return navigatedBy(
    [...listOf(state, hostKey).byId.values()].map((record) => ({
      ...record.constellation,
      record,
    })),
    sessionId,
    (id) => sessions?.get(id)?.session.starter
  );
};

/** The Constellation a Navigator's tab shows (its pick, else the live one, else the newest). */
export const navigatedRecord = (
  state: AppState,
  hostKey: string,
  sessionId: string,
  picked: ShownPick | null
): ConstellationRecord | null =>
  shownOf(navigatedRecords(state, hostKey, sessionId), picked)?.record ?? null;

/** What a session's Output shows: the Constellation it leads, else the one it navigates (ADR 0124). */
export interface ViewedConstellation {
  readonly record: ConstellationRecord;
  readonly role: ViewerRole;
}

export const useViewedConstellation = (
  hostKey: string,
  sessionId: string
): ViewedConstellation | null => {
  const lead = useLeadConstellation(hostKey, sessionId);
  // A Navigator's own pick in its selector lives under its own key.
  const picked = useLeadUi(leadKey(hostKey, sessionId)).shown;

  const navigated = useApp((s) =>
    lead === null ? navigatedRecord(s, hostKey, sessionId, picked) : null
  );

  return useMemo(() => {
    if (lead !== null) return { record: lead, role: "lead" };

    return navigated === null ? null : { record: navigated, role: "navigator" };
  }, [lead, navigated]);
};

/** Every Constellation this session navigates or navigated, in the selector's order. */
export const useNavigatedConstellations = (
  hostKey: string,
  sessionId: string
): ReadonlyArray<LedConstellation> => {
  const select = useMemo(
    () => (s: AppState) =>
      navigatedRecords(s, hostKey, sessionId).map(({ record: { constellation: c } }) => ({
        id: c.id,
        name: c.name,
        state: c.state,
      })),
    [hostKey, sessionId]
  );

  return useStable(select, printLed);
};

/** One entry in the header's selector. */
export interface LedConstellation {
  readonly id: string;
  readonly name: string;
  readonly state: ConstellationRecord["constellation"]["state"];
}

const printLed = (list: ReadonlyArray<LedConstellation>) =>
  list.map((c) => `${c.id}|${c.state}|${c.name}`).join("\n");

/** Every Constellation this session leads or led, in the selector's order. */
export const useLedConstellations = (
  hostKey: string,
  leadSessionId: string
): ReadonlyArray<LedConstellation> => {
  const select = useMemo(
    () => (s: AppState) =>
      ledRecords(s, hostKey, leadSessionId).map(({ record: { constellation: c } }) => ({
        id: c.id,
        name: c.name,
        state: c.state,
      })),
    [hostKey, leadSessionId]
  );

  return useStable(select, printLed);
};

/** A snapshot that keeps its identity while its fingerprint holds, so frames don't re-render. */
const useStable = <A>(select: (s: AppState) => A, print: (a: A) => string): A => {
  const { store } = useConnection();

  const snapshot = useMemo(() => {
    let last: { readonly key: string; readonly value: A } | null = null;

    return () => {
      const value = select(store.getState());
      const key = print(value);

      if (last !== null && last.key === key) return last.value;
      last = { key, value };

      return value;
    };
  }, [store, select, print]);

  return useSyncExternalStore(store.subscribe, snapshot);
};

export interface WorkerAttempt {
  readonly view: ConstellationRecord;
  /** The Lead's Host, where the Constellation lives. */
  readonly leadHostKey: string;
  readonly task: TaskData;
  readonly attempt: AttemptData;
}

const workerAttempt = (state: AppState, hostKey: string, sessionId: string) => {
  const hostId = state.hosts.find((h) => h.key === hostKey)?.status.host?.hostId;

  for (const [leadHostKey, model] of Object.entries(state.constellations)) {
    for (const view of model.byId.values()) {
      const attempt = view.constellation.attempts.findLast(
        (a) => a.sessionId === sessionId && (hostId === undefined || a.hostId === hostId)
      );

      const task = view.constellation.tasks.find((t) => t.id === attempt?.taskId);

      if (attempt !== undefined && task !== undefined) return { view, leadHostKey, task, attempt };
    }
  }

  return null;
};

/** The worker's latest Attempt, when this session is one (across every Host's graphs). */
export const useWorkerAttempt = (hostKey: string, sessionId: string): WorkerAttempt | null => {
  const select = useMemo(
    () => (s: AppState) => workerAttempt(s, hostKey, sessionId),
    [hostKey, sessionId]
  );

  return useStable(select, printWorker);
};

const printWorker = (w: WorkerAttempt | null) =>
  w === null ? "" : `${w.leadHostKey}|${w.view.sequence}|${w.attempt.id}|${w.attempt.revision}`;

const printFacts = (map: ReadonlyMap<string, WorkerFacts>) => JSON.stringify([...map]);

const printSetups = (map: ReadonlyMap<string, SetupFact>) =>
  [...map]
    .map(([task, f]) => `${task}|${f.hostKey}|${f.run.id}|${f.run.status}|${f.failed}`)
    .join();

/** Each Task's latest worktree setup, joined across Hosts (a worker may run off the Lead's Host). */
const useSetups = (constellationId: string | null, leadHostId: string | null) => {
  const select = useMemo(
    () => (state: AppState) =>
      constellationId === null || leadHostId === null
        ? new Map<string, SetupFact>()
        : setupsOf(setupSources(state.hosts, state.hostModels), constellationId, leadHostId),
    [constellationId, leadHostId]
  );

  return useStable(select, printSetups);
};

/** Whether the Constellation hasn't ended and its Lead's Agent Session is archived (ENG-1262). */
export const useLeaderless = (hostKey: string, c: ConstellationRecord["constellation"]): boolean =>
  useApp((s) =>
    isLeaderless(c, s.hostModels[hostKey]?.sessions.get(c.leadSessionId)?.session.state)
  );

/** The rail's facts for one Constellation: worker liveness, receipts, the Lead's own context. */
export const useFacts = (
  record: ConstellationRecord | null,
  loadHeld: LoadHeld = NONE_HELD
): Facts => {
  const { store } = useConnection();
  const signals = useSignals();
  const now = useNow();
  const c = record?.constellation ?? null;
  const projections = record?.projections ?? null;

  const select = useMemo(
    () => (state: AppState) => {
      const map = new Map<string, WorkerFacts>();

      if (c === null || projections === null) return map;
      const latest = new Map(c.attempts.map((a) => [a.taskId, a]));
      const observed = new Map(projections.map((p) => [p.latestAttemptId, p.liveness]));

      for (const a of latest.values())
        map.set(a.id, workerFactsFrom(state, c, a, signals, observed.get(a.id) ?? null, loadHeld));

      return map;
    },
    [c, projections, signals, loadHeld]
  );

  const workers = useStable(select, printFacts);
  const setups = useSetups(c?.id ?? null, c?.hostId ?? null);
  const lead = useApp((s) => (c === null ? null : leadFactsOf(s, c.hostId, c.leadSessionId)));
  const leadContext = c === null ? undefined : signals.leadContext.get(c.leadSessionId);

  return useMemo(
    (): Facts => ({
      now,
      worker: (attempt) => workers.get(attempt.id) ?? NO_FACTS,
      receipt: (ref) => receiptFrom(store.getState(), ref, signals),
      setup: (taskId) => setups.get(taskId) ?? null,
      lead: {
        harness: lead?.harness ?? null,
        model: lead?.model ?? null,
        contextPercent: leadContext ?? lead?.context ?? null,
      },
    }),
    [now, workers, setups, store, signals, lead, leadContext]
  );
};

const leadCache = new Map<
  string,
  { harness: string; model: string | null; context: number | null }
>();

const leadFactsOf = (state: AppState, hostId: string, sessionId: string) => {
  const hostKey = hostKeyOf(state.hosts, hostId);

  const session =
    hostKey === null ? null : (state.hostModels[hostKey]?.sessions.get(sessionId)?.session ?? null);

  if (session === null) return null;
  const usage = session.contextUsage;

  const context =
    usage === null || usage.windowTokens === null || usage.windowTokens <= 0
      ? null
      : Math.round((usage.usedTokens / usage.windowTokens) * 100);

  const prior = leadCache.get(sessionId);

  if (
    prior?.harness === session.harness &&
    prior.model === session.model &&
    prior.context === context
  )
    return prior;
  const next = { harness: session.harness, model: session.model, context };

  leadCache.set(sessionId, next);

  return next;
};

/** The Task the Lead's Intent column has focused, for the sidebar's selected worker row. */
export const useFocusedTask = (hostKey: string, leadSessionId: string): string | null => {
  const ui = useLeadUi(leadKey(hostKey, leadSessionId));

  return focusedTaskId(ui.focus, ui.viewing);
};

export interface FocusTarget {
  readonly hostKey: string;
  readonly leadSessionId: string;
  /** The Constellation the focus is on; absent, it applies to whichever the Lead shows. */
  readonly constellationId?: string;
}

const setFocus = ({ hostKey, leadSessionId }: FocusTarget, focus: Focus | null) =>
  patchLeadUi(leadKey(hostKey, leadSessionId), (ui) => {
    // Selection follows a focus on the Constellation shown, never one set on another.
    const taskId = focusedTaskId(focus, ui.viewing);

    return { focus, selected: taskId === null ? ui.selected : `task:${taskId}` };
  });

const focusOn = (target: FocusTarget, focus: Focus): Focus =>
  target.constellationId === undefined
    ? focus
    : { ...focus, constellationId: target.constellationId };

/** Focus swaps for other features: select the Lead and show a worker, or the handover summary. */
export const useConstellationActions = () => {
  const { selectSession } = useShellActions();

  const select = (target: FocusTarget) =>
    // SAFETY: a Lead's id comes from Constellation.leadSessionId, itself a SessionId.
    selectSession({ hostKey: target.hostKey, sessionId: target.leadSessionId as SessionId });

  return {
    focusTask: (target: FocusTarget & { readonly taskId: string }) => {
      setFocus(target, focusOn(target, { kind: "task", taskId: target.taskId }));
      select(target);
    },
    openHandover: (target: FocusTarget & { readonly revision: number }) => {
      setFocus(target, focusOn(target, { kind: "handover", revision: target.revision }));
      select(target);
    },
    /** Selects the Lead with "Message the lead about B1" open (a worker row's menu). */
    messageLead: (
      target: FocusTarget & {
        readonly taskId: string;
        readonly title: string;
        readonly authority: MessageAuthority;
      }
    ) => {
      patchLeadUi(leadKey(target.hostKey, target.leadSessionId), () => ({
        draft: draftAbout(target.taskId, target.title, target.authority),
      }));
      select(target);
    },
    /** Back to the Lead's own conversation (the sidebar's Lead row). */
    unfocusTask: (target: FocusTarget) => setFocus(target, null),
  };
};

export { setFocus };

/** Swaps the Lead's Intent to a worker without selecting the Lead (callers select it). */
export const focusTask = (target: FocusTarget & { readonly taskId: string }) =>
  setFocus(target, focusOn(target, { kind: "task", taskId: target.taskId }));

/** Shows the Lead's own conversation again (the sidebar's Lead row). */
export const unfocusTask = (target: FocusTarget) => setFocus(target, null);

/** The branch checked out where the Lead works, from its session's cwd; null when unknown. */
export const useLeadBranch = (hostKey: string | null, leadSessionId: SessionId): string | null =>
  useApp((s) => {
    const model = hostKey === null ? undefined : s.hostModels[hostKey];
    const cwd = model?.sessions.get(leadSessionId)?.session.cwd;

    if (model === undefined || cwd === undefined) return null;

    for (const wt of model.worktrees.values()) if (wt.path === cwd) return wt.branch;

    return null;
  });
