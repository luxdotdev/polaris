/** An agent session and its Turns, followed over `subscribeSession` and re-read after its events. */
import type { DaemonClient } from "@polaris/client/rpc";
import { type AgentSession, SessionId, SessionStreamItem, type Turn } from "@polaris/protocol";
import { createLatest } from "@polaris/view-state";
import { Effect, Fiber, Option, Stream } from "effect";

export interface SessionView {
  readonly session: AgentSession;
  readonly turns: ReadonlyArray<Turn>;
}

export type Loaded<A> =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly value: A }
  | { readonly kind: "failed"; readonly message: string };

/** Events arrive in bursts (a Turn's items, then its end): one re-read per burst. */
const REFRESH_MS = 150;

/** Enough Turns to number the reviewed one and know what was accepted. */
const TURN_LIMIT = 30;

const readSession = (client: DaemonClient, sessionId: SessionId) =>
  client
    .subscribeSession({ sessionId, afterSequence: null, turnLimit: TURN_LIMIT })
    .pipe(
      Stream.runHead,
      Effect.map(Option.filter(SessionStreamItem.guards.Snapshot)),
      Effect.map(
        Option.map((s): SessionView => ({ session: s.session, turns: s.turns.map((t) => t.turn) }))
      ),
      Effect.map(Option.getOrNull)
    );

export const followSession = (
  client: DaemonClient,
  sessionId: SessionId,
  set: (view: Loaded<SessionView>) => void,
  refreshMs = REFRESH_MS
) => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Only the newest re-read lands; one that answers after a newer one, or after the stop, is dropped.
  const reads = createLatest<"read">();

  const refresh = () => {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      const read = Effect.orElseSucceed(readSession(client, sessionId), () => null);

      void reads
        .run("read", () => Effect.runPromise(read))
        .then((answer) => {
          const view = Option.getOrNull(answer);

          if (view !== null) set({ kind: "ready", value: view });
        });
    }, refreshMs);
  };

  const fiber = Effect.runFork(
    client.subscribeSession({ sessionId, afterSequence: null, turnLimit: TURN_LIMIT }).pipe(
      Stream.runForEach((item) =>
        Effect.sync(() => {
          if (SessionStreamItem.guards.Snapshot(item))
            set({
              kind: "ready",
              value: { session: item.session, turns: item.turns.map((t) => t.turn) },
            });
          else if (SessionStreamItem.guards.Event(item)) refresh();
        })
      ),
      Effect.catchTag("NotFound", () =>
        Effect.sync(() => set({ kind: "failed", message: "This agent session isn't on the host" }))
      ),
      // A lost connection ends the stream; the next one resubscribes.
      Effect.ignore
    )
  );

  return () => {
    if (timer !== null) clearTimeout(timer);
    reads.cancel("read");
    void Effect.runPromise(Fiber.interrupt(fiber));
  };
};

const LOADING = { kind: "loading" } as const;

const idle = () => undefined;

/**
 * The session a Review follows, outside React: `sync` is told the Host's client, the Host and the
 * session after each render. Another Host or session starts afresh, so nothing of the last one
 * shows; a new client for the same one (a reconnect) keeps what was loaded while it follows again.
 */
export const createSessionFeed = (refreshMs = REFRESH_MS) => {
  const listeners = new Set<() => void>();
  let key: string | null = null;
  let client: DaemonClient | null = null;
  let view: Loaded<SessionView> = LOADING;
  let stop: () => void = idle;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const unfollow = () => {
    stop();
    stop = idle;
    client = null;
  };

  const sync = (next: DaemonClient | null, hostId: string | null, sessionId: string) => {
    const nextKey = JSON.stringify([hostId, sessionId]);

    if (nextKey !== key) {
      unfollow();
      key = nextKey;
      view = LOADING;
      notify();
    }

    if (next === client) return;
    unfollow();
    client = next;

    if (next === null) return;
    let following = true;

    const stopFollow = followSession(
      next,
      SessionId.make(sessionId),
      (loaded) => {
        if (!following) return;
        view = loaded;
        notify();
      },
      refreshMs
    );

    stop = () => {
      following = false;
      stopFollow();
    };
  };

  return {
    sync,
    /** What shows for `hostId` and `sessionId`: loading until they are the ones followed. */
    get: (hostId: string | null, sessionId: string): Loaded<SessionView> =>
      JSON.stringify([hostId, sessionId]) === key ? view : LOADING,
    dispose: () => {
      unfollow();
      key = null;
      view = LOADING;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => void listeners.delete(listener);
    },
  };
};

export type SessionFeed = ReturnType<typeof createSessionFeed>;
