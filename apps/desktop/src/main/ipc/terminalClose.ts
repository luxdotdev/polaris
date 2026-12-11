/**
 * `terminal.close` for every Client caller. The Daemon keeps a terminal and its scrollback until
 * it is closed, so a close the Host can't take now is sent when the Host next connects (V-343).
 */
import type { HostConnection, LiveSession } from "@polaris/client";
import { Effect } from "effect";
import { HostDirectory, toIpcError } from "../hosts.ts";

type CloseInput = Parameters<LiveSession["client"]["terminal.close"]>[0];

const send = (session: LiveSession, input: CloseInput) => session.client["terminal.close"](input);

/** Waits for the Host's next Live Session, then closes; a failure then is the Host's answer. */
const later = (connection: HostConnection, input: CloseInput) =>
  connection.awaitSession.pipe(
    Effect.flatMap((session) => send(session, input)),
    Effect.ignore
  );

/** Closes now, or once the Host is back when it isn't connected; either way the reply is done. */
export const closeTerminal = (hostKey: string, input: CloseInput) =>
  HostDirectory.use((dir) => dir.connection(hostKey)).pipe(
    Effect.flatMap((connection) =>
      Effect.flatMap(connection.session, (session) => send(session, input)).pipe(
        Effect.catchTag("NotConnected", () => Effect.forkDetach(later(connection, input)))
      )
    ),
    Effect.mapError(toIpcError),
    Effect.as(null)
  );
