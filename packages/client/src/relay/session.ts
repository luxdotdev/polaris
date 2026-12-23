/**
 * One end-to-end session to a Host over a relay socket, as a ByteTransport: the hybrid Noise
 * handshake (ADR 0127) to the Host's static key, then sealed records both ways. The session ends
 * when the socket drops or the Host goes offline; the Connection State reconnects and
 * resume picks up from there, as after any dropped connection.
 */
import { type ByteTransport, TransportError } from "@polaris/protocol";
import type { RelayAddress } from "@polaris/protocol/relay";
import {
  readRecord,
  RecordType,
  RelayInitiator,
  type RelaySession,
  type StaticKeyPair,
  type StaticDh,
} from "@polaris/protocol/relay/party";
import { Cause, Effect, Queue, Stream } from "effect";
import type { RelaySocket } from "./socket.ts";

/** What a session uses of its relay socket; tests stand a fake relay behind it. */
export type SessionSocket = Pick<
  RelaySocket,
  | "start"
  | "isReady"
  | "isOnline"
  | "changed"
  | "listen"
  | "send"
  | "heardMark"
  | "heardSince"
  | "suspect"
  | "lastError"
>;

/** How long a session waits for the relay, the Host's presence and its handshake reply. */
export const OPEN_TIMEOUT_MS = 10_000;

/** After ready, how long to wait for the relay to say the Host is online before trying anyway. */
const PRESENCE_GRACE_MS = 1_000;

export interface RelayPeer {
  readonly address: RelayAddress;
  readonly noiseKey: Uint8Array;
}

const sameTag = (a: Uint8Array, b: Uint8Array) =>
  a.byteLength === b.byteLength && a.every((byte, i) => byte === b[i]);

const failure = (message: string) => new TransportError({ message });

/** Pause before a handshake the relay dropped is sent again. */
const RETRY_MS = 250;

/** Why a handshake ended: `retry` when the relay dropped it and a later one may land. */
class Unanswered {
  constructor(
    readonly failure: TransportError,
    readonly retry: boolean
  ) {}
}

/** Waits until `ready` holds, re-checking on every socket change; false at the deadline. */
const waitFor = async (socket: SessionSocket, ready: () => boolean, deadline: number) => {
  while (!ready()) {
    const left = deadline - Date.now();

    if (left <= 0) return false;
    await Promise.race([socket.changed(), new Promise((resolve) => setTimeout(resolve, left))]);
  }

  return true;
};

interface Pending {
  resolve: (session: RelaySession) => void;
  reject: (error: Unanswered) => void;
}

/** Sends the init and resolves with the session once the Host's reply for this tag arrives. */
const handshake = async (
  socket: SessionSocket,
  host: RelayPeer,
  noise: StaticKeyPair | StaticDh,
  payload: Uint8Array | undefined,
  deadline: number
): Promise<RelaySession> => {
  const initiator =
    "derive" in noise
      ? await RelayInitiator.withDh(noise, host.noiseKey, payload)
      : new RelayInitiator(noise, host.noiseKey, payload);

  return new Promise((resolve, reject) => {
    const pending: Pending = { resolve, reject };
    let timer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;

    // A reply, a loss, the timer and a failed send can all race: only the first one counts.
    const settle = (outcome: () => void) => {
      if (settled) return;
      settled = true;

      if (timer !== null) clearTimeout(timer);
      unlisten();
      outcome();
      // Answered or abandoned, this attempt is over: its pending secrets go (ADR 0127).
      initiator.dispose();
    };

    let finishing = false;

    const failed = () =>
      settle(() =>
        pending.reject(new Unanswered(failure("the Host's handshake reply failed"), false))
      );

    const unlisten = socket.listen(host.address, {
      record: (record) => {
        if (finishing || settled) return;

        try {
          const { type, tag } = readRecord(record);

          // Replies to an earlier attempt, or data of an old session, are not ours.
          if (type !== RecordType.Reply || !sameTag(tag, initiator.tag)) return;
          finishing = true;
          const session = initiator.finish(record);

          if (session instanceof Promise)
            void session.then((value) => settle(() => pending.resolve(value)), failed);
          else settle(() => pending.resolve(session));
        } catch {
          failed();
        }
      },
      lost: (reason) => settle(() => pending.reject(new Unanswered(failure(reason), true))),
    });

    const mark = socket.heardMark;

    timer = setTimeout(
      () =>
        settle(() => {
          // Not a word from the relay since the init: the socket may be dead, or the Host refused.
          if (!socket.heardSince(mark)) socket.suspect("the relay stopped answering");
          pending.reject(new Unanswered(failure("the Host did not answer the handshake"), false));
        }),
      Math.max(0, deadline - Date.now())
    );

    void socket.send(host.address, [initiator.init]).then((sent) => {
      if (!sent) settle(() => pending.reject(new Unanswered(failure(socket.lastError), true)));
    });
  });
};

/**
 * Opens a Noise session to `host`; with `payload`, it rides encrypted in the init. A Host
 * the relay can't reach yet (it is reconnecting, or only now listing the device) is tried
 * again until the deadline, each time with a fresh handshake.
 */
export const openSession = async (
  socket: SessionSocket,
  host: RelayPeer,
  noise: StaticKeyPair | StaticDh,
  payload?: Uint8Array,
  timeoutMs = OPEN_TIMEOUT_MS
): Promise<RelaySession> => {
  const deadline = Date.now() + timeoutMs;
  socket.start();

  for (;;) {
    if (!(await waitFor(socket, () => socket.isReady, deadline))) throw failure(socket.lastError);
    // Presence usually arrives with ready; an unlinked device never gets one, so try anyway.
    await waitFor(
      socket,
      () => socket.isOnline(host.address),
      Math.min(deadline, Date.now() + PRESENCE_GRACE_MS)
    );

    try {
      return await handshake(socket, host, noise, payload, deadline);
    } catch (error) {
      if (!(error instanceof Unanswered)) throw error;

      if (!error.retry || Date.now() + RETRY_MS >= deadline) throw error.failure;
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
};

/** The session's bytes: what the Wire writes is sealed for the Host, and its records opened. */
const sessionTransport = (
  socket: SessionSocket,
  host: RelayPeer,
  session: RelaySession
): Effect.Effect<ByteTransport, never, never> =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<Uint8Array, TransportError | Cause.Done>();
    let open = true;
    /** The socket's mark at this session's latest record. */
    let lastRecord = socket.heardMark;

    const end = (error: TransportError | null) => {
      if (!open) return;
      open = false;
      unlisten();
      session.dispose();

      if (error === null) Queue.endUnsafe(queue);
      else Queue.failCauseUnsafe(queue, Cause.fail(error));
    };

    const unlisten = socket.listen(host.address, {
      record: (record) => {
        if (!open) return;

        try {
          const { type, tag } = readRecord(record);

          // A stray reply or another session's data (a reconnect's leftovers) is skipped.
          if (type !== RecordType.Data || !sameTag(tag, session.tag)) return;
          lastRecord = socket.heardMark;
          Queue.offerUnsafe(queue, session.open(record));
        } catch {
          end(failure("a record from the Host failed authentication"));
        }
      },
      lost: () => end(null),
    });

    return {
      incoming: Stream.fromQueue(queue),
      write: (bytes) =>
        open
          ? Effect.flatMap(
              Effect.tryPromise({
                try: () => socket.send(host.address, session.seal(bytes)),
                catch: (cause) => new TransportError({ message: "sealing failed", cause }),
              }),
              (sent) => (sent ? Effect.void : Effect.fail(failure(socket.lastError)))
            )
          : Effect.fail(failure("the relay session ended")),
      close: Effect.sync(() => {
        const quiet = open && !socket.heardSince(lastRecord);
        end(null);

        // The socket may be dead; it is redialled only if the relay doesn't answer a probe either.
        if (quiet) socket.suspect("the relay went quiet");
      }),
    } satisfies ByteTransport;
  });

/** A ByteTransport to `host` over `socket`; closing the scope ends the session. */
export const relaySessionTransport = (
  socket: SessionSocket,
  host: RelayPeer,
  noise: StaticKeyPair | StaticDh,
  payload?: Uint8Array,
  timeoutMs = OPEN_TIMEOUT_MS
) =>
  Effect.acquireRelease(
    Effect.flatMap(
      Effect.tryPromise({
        try: () => openSession(socket, host, noise, payload, timeoutMs),
        catch: (cause) =>
          cause instanceof TransportError ? cause : new TransportError({ message: String(cause) }),
      }),
      (session) => sessionTransport(socket, host, session)
    ),
    (transport) => transport.close
  );
