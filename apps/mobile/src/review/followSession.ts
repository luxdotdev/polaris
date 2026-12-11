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
