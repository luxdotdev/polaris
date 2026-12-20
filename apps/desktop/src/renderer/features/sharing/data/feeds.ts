/**
 * Sharing's data from the main process: the Invites and sessions shared with you, who has a
 * session open, and which of your sessions are shared (the people glyph in their rows).
 */
import type { SessionId } from "@polaris/protocol";
import { createLatest } from "@polaris/view-state";
import { Option } from "effect";
import { useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { PresenceView, SharedWithMeView } from "../../../../shared/sharingContract.ts";
import { useApp } from "../../../shell/hooks.ts";
import { hasBridge, hasClientCapability, polaris } from "../../bridge.ts";

/** How a session's names read to whoever is looking (the Comments' `ActorViewer`). */
export interface SessionNames {
  /** The owner's name on a session shared with you; null on your own. */
  readonly owner: string | null;
  /** Your person there, as the Host names your Turns; null on your own Host. */
  readonly selfPersonId: string | null;
}

const OWN_SESSION: SessionNames = { owner: null, selfPersonId: null };

/** How names read in one session: the owner's name and your person when it is shared with you. */
export const actorViewerOf = (
  view: SharedWithMeView | null,
  hostKey: string,
  sessionId: string
): SessionNames => {
  const session = view?.sessions.find((s) => s.hostKey === hostKey && s.sessionId === sessionId);

  if (session === undefined) return OWN_SESSION;

  return {
    owner: session.owner.name ?? `@${session.owner.login}`,
    selfPersonId: session.selfPersonId,
  };
};

/**
 * The notice in place of the composer once a session's Share ended: nothing sent from here
 * would reach the owner's Host any more. Null while the Share stands, and on your own sessions.
 */
export const shareEndedNotice = (
  view: SharedWithMeView | null,
  hostKey: string,
  sessionId: string
): string | null => {
  const session = view?.sessions.find((s) => s.hostKey === hostKey && s.sessionId === sessionId);

  if (session === undefined || !session.ended) return null;

  return `This share ended. Ask ${actorViewerOf(view, hostKey, sessionId).owner} to share it again.`;
};

/** A Host others shared with you, dialled or not: one whose Shares all ended isn't, once relaunched. */
export const isSharedHost = (
  connected: ReadonlyArray<{ readonly key: string }>,
  view: SharedWithMeView | null,
  hostKey: string
): boolean =>
  connected.some((h) => h.key === hostKey) ||
  (view?.sessions.some((s) => s.hostKey === hostKey) ?? false);

const withMe = createStore<{ readonly view: SharedWithMeView | null }>(() => ({ view: null }));

/** The one feed's unsubscribe while it is open. */
let watching: (() => void) | null = null;

/** One `sharing.withMe` feed for every name on screen, opened by the first to ask. */
const watchWithMe = () => {
  if (watching !== null || !hasBridge() || !hasClientCapability("accounts")) return;
  watching = polaris().subscribe(
    "sharing.withMe",
    {},
    {
      items: (items) => {
        const latest = items.at(-1);

        if (latest !== undefined) withMe.setState({ view: latest });
      },
    }
  );
};

/** Tests: close the one feed, so the next reader opens it on the bridge installed now. */
export const forgetSharedView = () => {
  watching?.();
  watching = null;
  withMe.setState({ view: null });
};

/** Invites and sessions shared with you, from the one feed every surface shares. */
export const useSharedView = (): SharedWithMeView | null => {
  useEffect(watchWithMe, []);

  return useStore(withMe, (s) => s.view);
};

/** Who is reading a session's names: you as its owner, or as a Teammate on someone else's Host. */
export const useActorViewer = (hostKey: string, sessionId: string) => {
  useEffect(watchWithMe, []);
  const view = useStore(withMe, (s) => s.view);

  return useMemo(() => actorViewerOf(view, hostKey, sessionId), [view, hostKey, sessionId]);
};

/** The ended-Share notice for a session, or null (`shareEndedNotice`). */
export const useShareEndedNotice = (hostKey: string, sessionId: string): string | null =>
  shareEndedNotice(useSharedView(), hostKey, sessionId);

/** Whether the session is on another person's Host, shared with you. */
export const useOnSharedHost = (hostKey: string): boolean => {
  const connected = useApp((s) => s.sharedHosts);

  return isSharedHost(connected, useSharedView(), hostKey);
};

const NO_ONE: ReadonlyArray<PresenceView> = [];

/** Who has the session open now; empty for a session never shared (the feed then stays quiet). */
export const usePresence = (
  hostKey: string,
  sessionId: SessionId,
  enabled: boolean
): ReadonlyArray<PresenceView> => {
  const key = `${hostKey}\u0000${sessionId}`;
  const [seen, setSeen] = useState({ key, people: NO_ONE });

  useEffect(() => {
    if (!enabled) return undefined;

    return polaris().subscribe(
      "sharing.presence",
      { hostKey, sessionId },
      {
        items: (items) => {
          const latest = items.at(-1);

          if (latest !== undefined)
            setSeen({ key: `${hostKey}\u0000${sessionId}`, people: latest });
        },
      }
    );
  }, [hostKey, sessionId, enabled]);

  // A reading from another session, or from before sharing stopped, doesn't count.
  return enabled && seen.key === key ? seen.people : NO_ONE;
};

interface SharedSessions {
  /** Per Host: the connection epoch it was read at, and the sessions with a live Share. */
  readonly byHost: Readonly<
    Record<string, { readonly epoch: number; readonly ids: ReadonlySet<string> }>
  >;
}

const shared = createStore<SharedSessions>(() => ({ byHost: {} }));

const loading = new Map<string, Promise<void>>();

/** Per Host, the connection epoch its shares were last read at (`useIsShared`). */
const connectedAt = new Map<string, number>();

/** Per Host, only the newest read's answer is written (14-6). */
const reads = createLatest<string>();

/**
 * Reads a Host's shared sessions again: on each connection (`epoch`), and after a share or a
 * revoke, at the connection the header last asked at; with none asked, there is nothing to show.
 */
export const refreshSharedSessions = (hostKey: string, epoch?: number): Promise<void> => {
  if (epoch !== undefined) connectedAt.set(hostKey, epoch);
  const at = epoch ?? connectedAt.get(hostKey);

  if (at === undefined || !hasClientCapability("accounts")) return Promise.resolve();
  const key = `${hostKey}\u0000${at}`;
  const running = loading.get(key);

  if (running !== undefined && epoch !== undefined) return running;

  const load = reads
    .run(hostKey, () => polaris().request("sharing.sharedSessions", { hostKey }))
    .then((answer) => {
      // A newer read owns the Host; a refusal leaves the epoch unread.
      if (Option.isNone(answer) || !answer.value.ok) return;
      const ids = new Set(answer.value.value);

      shared.setState((s) => ({ byHost: { ...s.byHost, [hostKey]: { epoch: at, ids } } }));
    })
    .finally(() => {
      // A newer read for the same connection keeps its own entry.
      if (loading.get(key) === load) loading.delete(key);
    });

  loading.set(key, load);

  return load;
};

/** A Host's shared sessions as last read, and the connection they were read at. */
export const sharedSessionsOf = (hostKey: string) => shared.getState().byHost[hostKey];

/** Tests: forget every Host's shared sessions and the reads still out. */
export const resetSharedSessions = () => {
  shared.setState({ byHost: {} });
  loading.clear();
  connectedAt.clear();
};

/** Whether one of your sessions has a live Share; read once per connection of its Host. */
export const useIsShared = (hostKey: string, sessionId: string): boolean => {
  const epoch = useApp((s) => {
    const host = s.hosts.find((h) => h.key === hostKey);

    return host?.status.state === "connected" ? host.status.epoch : null;
  });

  const known = useStore(shared, (s) => s.byHost[hostKey]);

  useEffect(() => {
    if (epoch !== null && known?.epoch !== epoch) void refreshSharedSessions(hostKey, epoch);
  }, [hostKey, epoch, known?.epoch]);

  // Shares read at another connection don't count once the Host has reconnected.
  const current = known !== undefined && (epoch === null || known.epoch === epoch);

  return current && known.ids.has(sessionId);
};
