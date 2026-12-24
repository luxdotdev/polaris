/**
 * `terminal.close` for every Client caller. The Daemon keeps a terminal and its scrollback until
 * it is closed, so a close the Host didn't answer, because it is away or its link was lost during
 * the call, is sent on its next Live Session until one answers (V-343, V-346). It follows the Host
 * key, since changing a Host's settings replaces its connection, but only to the same Host ID.
 */
import {
  type HostConnection,
  isCapabilityRefusal,
  isDaemonDefect,
  type LiveSession,
} from "@polaris/client";
import type { HostId } from "@polaris/protocol";
import { Effect, Option, Predicate, Stream, SubscriptionRef } from "effect";
import { HostDirectory, toIpcError } from "../hosts.ts";

type Directory = HostDirectory["Service"];

type OpenInput = Parameters<LiveSession["client"]["terminal.open"]>[0];

type CloseInput = Parameters<LiveSession["client"]["terminal.close"]>[0];

const send = (session: LiveSession, input: CloseInput) => session.client["terminal.close"](input);

type CloseError = Effect.Error<ReturnType<typeof send>>;

/** The call got no answer, unlike a refusal or a defect, which the next session would repeat. */
const unanswered = (error: CloseError) =>
  Predicate.isTagged(error, "RpcClientError") &&
  !isCapabilityRefusal(error) &&
  !isDaemonDefect(error);

/** The Host each terminal this app opened runs on; a key alone can come to name another Host. */
const openedOn = new Map<string, HostId>();

/** `terminal.open`, remembering its Host for the close. */
export const openTerminal = (session: LiveSession, input: OpenInput) =>
  session.client["terminal.open"](input).pipe(
    Effect.tap(({ terminalId }) => Effect.sync(() => openedOn.set(terminalId, session.host.hostId)))
  );

/** The Host last seen under `hostKey`, also while its connection is being replaced. */
const lastSeen = (dir: Directory, hostKey: string) =>
  Effect.map(
    SubscriptionRef.get(dir.views),
    (views) => views.find((view) => view.key === hostKey)?.status.host?.hostId
  );

/** A close waiting for its Host. */
interface Kept {
  readonly hostKey: string;
  readonly input: CloseInput;
  /** Undefined when this app never learned it; the close then stays with `connection`. */
  readonly hostId: HostId | undefined;
  readonly connection: HostConnection | null;
  /** The session that didn't answer, which stays published for a moment. */
  readonly lost: LiveSession | null;
}

const sessionsOn = (connection: HostConnection | null): Stream.Stream<LiveSession | null> =>
  connection === null
    ? Stream.empty
    : (connection.sessionChanges ?? Stream.fromEffect(connection.awaitSession));

/** The Live Sessions under `hostKey`, across replaced connections; each one updates the views. */
const sessionsUnder = (dir: Directory, hostKey: string) =>
  SubscriptionRef.changes(dir.views).pipe(
    Stream.mapEffect(() =>
      Effect.match(dir.connection(hostKey), { onSuccess: (found) => found, onFailure: () => null })
    ),
    // By reference: a replaced connection is another object, however alike.
    Stream.changesWith((a, b) => a === b),
    Stream.switchMap(sessionsOn)
  );

/** Closes on the Host's next Live Session; any answer from the Host, an error too, ends it. */
const later = (dir: Directory, kept: Kept): Effect.Effect<void> =>
  (kept.hostId === undefined ? sessionsOn(kept.connection) : sessionsUnder(dir, kept.hostKey)).pipe(
    Stream.filter((session) => session !== null),
    Stream.filter(
      (session) =>
        session !== kept.lost && (kept.hostId ?? session.host.hostId) === session.host.hostId
    ),
    Stream.runHead,
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (session) =>
          send(session, kept.input).pipe(
            Effect.catchIf(unanswered, () =>
              later(dir, { ...kept, hostId: session.host.hostId, lost: session })
            ),
            Effect.ignore
          ),
      })
    )
  );

/** Closes now, or once the Host is back when it can't answer; either way the reply is done. */
export const closeTerminal = (hostKey: string, input: CloseInput) =>
  Effect.gen(function* () {
    const dir = yield* HostDirectory;
    const hostId = openedOn.get(input.terminalId) ?? (yield* lastSeen(dir, hostKey));

    openedOn.delete(input.terminalId);

    const keep = (kept: Pick<Kept, "connection" | "lost"> & Partial<Kept>) =>
      Effect.asVoid(Effect.forkDetach(later(dir, { hostKey, input, hostId, ...kept })));

    const connection = yield* dir.connection(hostKey).pipe(
      // Between a replaced connection and its successor a known Host has none.
      Effect.catchTag("UnknownHost", (error) =>
        dir.entry(hostKey) === undefined ? Effect.fail(error) : Effect.succeed(null)
      )
    );

    if (connection === null) return yield* keep({ connection, lost: null });

    yield* connection.session.pipe(
      Effect.flatMap((session) =>
        hostId !== undefined && hostId !== session.host.hostId
          ? keep({ connection, lost: null })
          : send(session, input).pipe(
              Effect.catchIf(unanswered, () =>
                keep({ connection, lost: session, hostId: session.host.hostId })
              )
            )
      ),
      Effect.catchTag("NotConnected", () => keep({ connection, lost: null }))
    );
  }).pipe(Effect.mapError(toIpcError), Effect.as(null));
