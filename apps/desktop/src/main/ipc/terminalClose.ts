/**
 * `terminal.close` for every Client caller. The Daemon keeps a terminal and its scrollback until
 * it is closed, so a close the Host didn't answer, because it is away or its link was lost during
 * the call, is sent on its next Live Session until one answers (V-343, V-346).
 */
import {
  type HostConnection,
  isCapabilityRefusal,
  isDaemonDefect,
  type LiveSession,
} from "@polaris/client";
import { Effect, Option, Predicate, Stream } from "effect";
import { HostDirectory, toIpcError } from "../hosts.ts";

type CloseInput = Parameters<LiveSession["client"]["terminal.close"]>[0];

const send = (session: LiveSession, input: CloseInput) => session.client["terminal.close"](input);

type CloseError = Effect.Error<ReturnType<typeof send>>;

/** The call got no answer, unlike a refusal or a defect, which the next session would repeat. */
const unanswered = (error: CloseError) =>
  Predicate.isTagged(error, "RpcClientError") &&
  !isCapabilityRefusal(error) &&
  !isDaemonDefect(error);

/** A lost session stays published for a moment, so only a later one counts. */
const sessionAfter = (connection: HostConnection, lost: LiveSession | null) =>
  lost === null || connection.sessionChanges === undefined
    ? connection.awaitSession
    : connection.sessionChanges.pipe(
        Stream.filter((session) => session !== null),
        Stream.filter((session) => session.epoch > lost.epoch),
        Stream.runHead,
        Effect.map(Option.getOrThrow)
      );

/** Closes on the Live Session after `lost`; any answer from the Host, an error too, ends it. */
const later = (
  connection: HostConnection,
  input: CloseInput,
  lost: LiveSession | null
): Effect.Effect<void> =>
  sessionAfter(connection, lost).pipe(
    Effect.flatMap((session) =>
      send(session, input).pipe(
        Effect.catchIf(unanswered, () => later(connection, input, session)),
        Effect.ignore
      )
    )
  );

/** Closes now, or once the Host is back when it can't answer; either way the reply is done. */
export const closeTerminal = (hostKey: string, input: CloseInput) =>
  HostDirectory.use((dir) => dir.connection(hostKey)).pipe(
    Effect.flatMap((connection) => {
      const keep = (lost: LiveSession | null) =>
        Effect.asVoid(Effect.forkDetach(later(connection, input, lost)));

      return connection.session.pipe(
        Effect.flatMap((session) =>
          send(session, input).pipe(Effect.catchIf(unanswered, () => keep(session)))
        ),
        Effect.catchTag("NotConnected", () => keep(null))
      );
    }),
    Effect.mapError(toIpcError),
    Effect.as(null)
  );
