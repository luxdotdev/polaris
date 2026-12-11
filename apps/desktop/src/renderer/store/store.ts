/**
 * The renderer's store: the Host list with Connection States, each Host's read
 * model, and the open Agent Sessions. A zustand vanilla store, so feeds write
 * to it outside React and components read slices with `useSyncExternalStore`
 * selectors; updates land once per frame (see frameQueue.ts).
 */
import {
  type HostStreamItem,
  SCHEDULES_CAPABILITY,
  type ScheduleList,
  type SessionId,
  type SessionStreamItem,
} from "@polaris/protocol";
import { Data, Match, Predicate } from "effect";
import { createStore, type StoreApi } from "zustand/vanilla";
import type {
  Appearance,
  CachedHost,
  Density,
  HostView,
  PolarisApi,
  ThemeSource,
} from "../../shared/api.ts";
import { frameQueue } from "./frameQueue.ts";
import { noteHostKinds } from "./hostKinds.ts";
import { applyHostItem, emptyHostModel, type HostModel, modelFromSnapshot } from "./hostModel.ts";
import { seededSchedules } from "./hostSchedules.ts";
import type { Plain } from "./plain.ts";
import {
  applySessionItem,
  emptySessionModel,
  resetFeed,
  type SessionModel,
} from "./sessionModel.ts";
import {
  applyConstellationHostItems,
  type ConstellationsModel,
  emptyConstellations,
} from "../features/constellation/model/index.ts";

export interface AppState {
  /** Your Hosts: every one but those reached for sessions others shared with you. */
  readonly hosts: ReadonlyArray<HostView>;
  /** Other people's Hosts, reached through the relay for sessions they shared with you. */
  readonly sharedHosts: ReadonlyArray<HostView>;
  /** False until main first lists the Hosts, so "none yet" isn't read as "none at all". */
  readonly hostsListed: boolean;
  readonly hostModels: Readonly<Record<string, HostModel>>;
  /** Keyed by `sessionKey(hostKey, sessionId)`. */
  readonly sessions: Readonly<Record<string, SessionModel>>;
  /** The density step, for the few sizes that are numbers rather than CSS tokens (tiles). */
  readonly density: Density;
  /** The theme setting ("system" follows macOS); Mission Control's toggle reads it. */
  readonly theme: ThemeSource;
  /** Each Host's Constellations, folded from its feed (features/constellation). */
  readonly constellations: Readonly<Record<string, ConstellationsModel>>;
}

export const initialState: AppState = {
  hosts: [],
  sharedHosts: [],
  hostsListed: false,
  hostModels: {},
  sessions: {},
  density: "calm",
  theme: "system",
  constellations: {},
};

export const sessionKey = (hostKey: string, sessionId: string) => `${hostKey}\u0000${sessionId}`;

/** The Host this Client calls `hostKey` for a Daemon's `hostId`, once it has connected. */
export const hostKeyOf = (hosts: ReadonlyArray<HostView>, hostId: string): string | null =>
  hosts.find((h) => h.status.host?.hostId === hostId)?.key ?? null;

type Update =
  | { readonly kind: "hosts"; readonly hosts: ReadonlyArray<HostView> }
  | { readonly kind: "host"; readonly hostKey: string; readonly item: HostItem }
  | { readonly kind: "session"; readonly key: string; readonly item: SessionStreamItem }
  /** A session's feed (re)opened: a new epoch, not current until its own `Synchronized`. */
  | { readonly kind: "session-open"; readonly key: string };

/** A `schedules.list` answer, queued in order with the Host feed (`seedSchedules`). */
class ScheduleSeed extends Data.TaggedClass("ScheduleSeed")<{
  readonly list: Plain<ScheduleList>;
}> {}

type HostItem = HostStreamItem | ScheduleSeed;

const applyHostUpdate = (
  model: HostModel,
  item: HostItem,
  capabilities: ReturnType<typeof capabilitiesOf>
): HostModel => {
  if (!Predicate.isTagged(item, "ScheduleSeed")) return applyHostItem(model, item, capabilities);
  const schedules = seededSchedules(model, item.list);

  return schedules === null ? model : { ...model, schedules };
};

/** A session feed's item, or the start of a new epoch of it. */
type SessionFold = SessionStreamItem | "epoch";

const groupBy = <A>(items: ReadonlyArray<A>, key: (a: A) => string) => {
  const groups = new Map<string, Array<A>>();

  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);

    if (group === undefined) groups.set(k, [item]);
    else group.push(item);
  }

  return groups;
};

interface GroupFold<M, I> {
  readonly current: Readonly<Record<string, M>>;
  readonly groups: ReadonlyMap<string, ReadonlyArray<I>>;
  readonly apply: (model: M | undefined, group: ReadonlyArray<I>, key: string) => M;
}

/** A new record with each group folded in; the same record when there is nothing to fold. */
const foldGroups = <M, I>({ current, groups, apply }: GroupFold<M, I>) => {
  if (groups.size === 0) return current;

  const folded = [...groups].map(([key, group]): [string, M] => [
    key,
    apply(current[key], group, key),
  ]);

  return { ...current, ...Object.fromEntries(folded) };
};

/** What the Host announced, once connected; none while it isn't listed. */
const capabilitiesOf = (hosts: ReadonlyArray<HostView>, hostKey: string) =>
  hosts.find((h) => h.key === hostKey)?.status.capabilities ?? [];

/**
 * The session keys whose Host left `connected` between two Host lists. Only leaving counts: the
 * resumed feed's own `Synchronized` may land before the list says it is back.
 */
const sessionsOfLeftHosts = (
  before: ReadonlyArray<HostView>,
  after: ReadonlyArray<HostView>,
  keys: ReadonlyArray<string>
) => {
  const now = new Map(after.map((h) => [h.key, h.status.state]));

  const moved = before.flatMap((h) =>
    h.status.state === "connected" && now.has(h.key) && now.get(h.key) !== "connected"
      ? [h.key]
      : []
  );

  return keys.filter((key) => moved.some((hostKey) => key.startsWith(sessionKey(hostKey, ""))));
};

/** Folds one frame's updates into the state; pure, so it is unit-tested. */
export const reduceUpdates = (state: AppState, updates: ReadonlyArray<Update>): AppState => {
  let hosts = state.hosts;
  let sharedHosts = state.sharedHosts;
  let hostsListed = state.hostsListed;
  const hostItems: Array<{ hostKey: string; item: HostItem }> = [];
  const sessionItems: Array<{ key: string; item: SessionFold }> = [];

  for (const u of updates) {
    if (u.kind === "hosts") {
      const before = [...hosts, ...sharedHosts];
      ({ own: hosts, shared: sharedHosts } = partitionHosts(u.hosts, hosts, sharedHosts));
      hostsListed = true;
      const keys = [...Object.keys(state.sessions), ...sessionItems.map((s) => s.key)];

      for (const key of new Set(sessionsOfLeftHosts(before, [...hosts, ...sharedHosts], keys)))
        sessionItems.push({ key, item: "epoch" });
    } else if (u.kind === "host") hostItems.push(u);
    else if (u.kind === "session-open") sessionItems.push({ key: u.key, item: "epoch" });
    else sessionItems.push(u);
  }

  // Only copy what changed: a frame of deltas must not re-render Host-level views.
  const hostModels = foldGroups({
    current: state.hostModels,
    groups: groupBy(hostItems, (h) => h.hostKey),
    apply: (model, group, hostKey) => {
      const capabilities = capabilitiesOf([...hosts, ...sharedHosts], hostKey);

      return group.reduce(
        (next, { item }) => applyHostUpdate(next, item, capabilities),
        model ?? emptyHostModel
      );
    },
  });

  const constellations = foldGroups({
    current: state.constellations,
    groups: groupBy(hostItems, (h) => h.hostKey),
    apply: (model, group) =>
      applyConstellationHostItems(
        model ?? emptyConstellations,
        group.flatMap((g) => (Predicate.isTagged(g.item, "ScheduleSeed") ? [] : [g.item]))
      ),
  });

  const sessions = foldGroups({
    current: state.sessions,
    groups: groupBy(sessionItems, (s) => s.key),
    apply: (model, group) =>
      group.reduce(
        (m, { item }) => (item === "epoch" ? resetFeed(m) : applySessionItem(m, item)),
        model ?? emptySessionModel
      ),
  });

  return { ...state, hosts, sharedHosts, hostsListed, hostModels, sessions, constellations };
};

/** Splits main's Host list into your Hosts and shared ones; an unchanged side keeps its array. */
const partitionHosts = (
  all: ReadonlyArray<HostView>,
  own: ReadonlyArray<HostView>,
  shared: ReadonlyArray<HostView>
) => {
  if (!all.some((h) => h.shared === true))
    return { own: all, shared: shared.length === 0 ? shared : [] };
  const nextShared = all.filter((h) => h.shared === true);
  const nextOwn = all.filter((h) => h.shared !== true);

  const same = (a: ReadonlyArray<HostView>, b: ReadonlyArray<HostView>) =>
    a.length === b.length && a.every((h, i) => h === b[i]);

  return {
    own: same(nextOwn, own) ? own : nextOwn,
    shared: same(nextShared, shared) ? shared : nextShared,
  };
};

/** A Host model painted from the cache, marked so, until its live Snapshot arrives. */
export const cachedModel = (cached: CachedHost): HostModel => ({
  ...modelFromSnapshot(cached),
  fromCache: true,
});

/** Snapshot of a synchronized model for the cache; null while it is still from the cache. */
export const toCached = (hostKey: string, model: HostModel): CachedHost | null => {
  if (!model.synchronized || model.fromCache) return null;

  return {
    hostKey,
    sequence: model.sequence,
    workspaces: [...model.workspaces.values()],
    worktrees: [...model.worktrees.values()],
    sessions: [...model.sessions.values()],
  };
};

export type AppStore = StoreApi<AppState>;

/** How long a changed Host waits before its put; leaving the window or quitting puts it sooner. */
export const CACHE_WRITE_DELAY_MS = 30_000;

export interface CacheWrites {
  /** A Host's model changed: put it within the delay, unless one is already waiting. */
  readonly changed: (hostKey: string) => void;
  /** Puts every waiting Host now; resolves once main has them. */
  readonly flush: () => Promise<void>;
}

/** At most one put per Host per delay, each with that Host's model at the time it is sent. */
export const cacheWrites = ({
  model,
  put,
  delayMs = CACHE_WRITE_DELAY_MS,
}: {
  readonly model: (hostKey: string) => HostModel;
  readonly put: (host: CachedHost) => Promise<void>;
  readonly delayMs?: number;
}): CacheWrites => {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const sending = new Set<Promise<void>>();

  const write = (hostKey: string) => {
    clearTimeout(timers.get(hostKey));
    timers.delete(hostKey);
    const host = toCached(hostKey, model(hostKey));

    if (host === null) return;
    const sent = put(host).finally(() => sending.delete(sent));

    sending.add(sent);
  };

  return {
    changed: (hostKey) => {
      if (!timers.has(hostKey))
        timers.set(
          hostKey,
          setTimeout(() => write(hostKey), delayMs)
        );
    },
    flush: async () => {
      for (const hostKey of timers.keys()) write(hostKey);
      await Promise.allSettled(sending);
    },
  };
};

export interface Connection {
  readonly store: AppStore;
  /** Opens (or shares) an Agent Session's feed; call the returned function to release it. */
  readonly openSession: (hostKey: string, sessionId: SessionId) => () => void;
  readonly setAppearance: (appearance: Appearance) => void;
  readonly setDensity: (density: Density) => void;
}

/** Connects a store to the main process: the Host list, every Host's feed, and the cache. */
export const connect = (api: PolarisApi): Connection => {
  const store = createStore<AppState>(() => initialState);

  const queue = frameQueue<Update>({
    apply: (updates) => store.setState((state) => reduceUpdates(state, updates), true),
  });

  const hostFeeds = new Set<string>();
  const sessionFeeds = new Map<string, { refs: number; close: () => void }>();

  const cache = cacheWrites({
    model: (hostKey) => store.getState().hostModels[hostKey] ?? emptyHostModel,
    put: async (host) => {
      await api.request("cache.put", { host });
    },
  });

  void api.request("cache.get", {}).then((result) => {
    if (!result.ok) return;
    store.setState((state) => {
      const hostModels = { ...state.hostModels };

      for (const cached of result.value) hostModels[cached.hostKey] ??= cachedModel(cached);

      return { ...state, hostModels };
    });
  });

  // The newest sequence queued from each Host's feed, so a seed lands after it and no earlier.
  const queuedSequence = new Map<string, number>();

  /**
   * Until a Daemon's Snapshot carries its Schedules (D1), one `schedules.list` seeds them. It is
   * queued only when nothing newer has come from the feed since; otherwise asked again.
   */
  const seedSchedules = (hostKey: string, tries = 3) => {
    void api.request("schedules.list", { hostKey }).then((result) => {
      if (!result.ok) return;

      if ((queuedSequence.get(hostKey) ?? 0) <= result.value.sequence)
        queue.push({ kind: "host", hostKey, item: new ScheduleSeed({ list: result.value }) });
      else if (tries > 1) seedSchedules(hostKey, tries - 1);
    });
  };

  const noteHostItem = (hostKey: string, item: HostStreamItem) => {
    const sequence = Match.value(item).pipe(
      Match.tagsExhaustive({
        Snapshot: (snapshot) => snapshot.sequence,
        Event: ({ envelope }) => envelope.sequence,
        SessionAttention: ({ sequence }) => sequence,
        Synchronized: ({ sequence }) => sequence,
      })
    );

    queuedSequence.set(hostKey, Math.max(queuedSequence.get(hostKey) ?? 0, sequence));

    const announced = capabilitiesOf(store.getState().hosts, hostKey).includes(
      SCHEDULES_CAPABILITY
    );

    // D1 adds `schedules` to the Snapshot; a Snapshot that has it needs no seed.
    if (Predicate.isTagged(item, "Snapshot") && !("schedules" in item) && announced)
      seedSchedules(hostKey);
  };

  const openHost = (hostKey: string) => {
    if (hostFeeds.has(hostKey)) return;
    hostFeeds.add(hostKey);
    api.subscribe(
      "host",
      { hostKey },
      {
        items: (items) => {
          for (const item of items) {
            if (Predicate.isTagged(item, "Snapshot")) queuedSequence.set(hostKey, 0);
            noteHostItem(hostKey, item);
            queue.push({ kind: "host", hostKey, item });
          }
        },
        end: () => hostFeeds.delete(hostKey),
      }
    );
  };

  api.subscribe(
    "hosts",
    {},
    {
      items: (lists) => {
        const hosts = lists.at(-1);

        if (hosts === undefined) return;
        noteHostKinds(hosts);
        queue.push({ kind: "hosts", hosts });

        for (const host of hosts) openHost(host.key);
      },
    }
  );

  store.subscribe((state, previous) => {
    for (const [hostKey, model] of Object.entries(state.hostModels))
      if (model !== previous.hostModels[hostKey]) cache.changed(hostKey);
  });

  api.onAppEvent((event) => {
    if (event.kind !== "cache-flush") return;
    void cache.flush().then(() => api.request("cache.flushed", { id: event.id }));
  });

  const openSession = (hostKey: string, sessionId: SessionId) => {
    const key = sessionKey(hostKey, sessionId);
    const existing = sessionFeeds.get(key);

    if (existing !== undefined) existing.refs++;
    else {
      // Whatever it held from before was current then; this opening must catch up again.
      if (store.getState().sessions[key] !== undefined) queue.push({ kind: "session-open", key });

      const close = api.subscribe(
        "session",
        { hostKey, sessionId, turnLimit: 20 },
        { items: (items) => items.forEach((item) => queue.push({ kind: "session", key, item })) }
      );

      sessionFeeds.set(key, { refs: 1, close });
    }

    return () => {
      const feed = sessionFeeds.get(key);

      if (feed === undefined || --feed.refs > 0) return;
      sessionFeeds.delete(key);
      feed.close();
    };
  };

  return {
    store,
    openSession,
    setAppearance: ({ density, theme }) => store.setState({ density, theme }),
    setDensity: (density) => store.setState({ density }),
  };
};
