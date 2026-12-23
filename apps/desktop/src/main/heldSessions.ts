import type { LiveSession } from "@polaris/client";
import { Stream } from "effect";

const ENROLMENT = "user-access.enrolment";

/** A live session narrowed to the RPCs a relay calls, and the watch that says when it may. */
export interface RelaySession<Rpc extends keyof LiveSession["client"]> {
  readonly capabilities: ReadonlyArray<string>;
  readonly client: Pick<LiveSession["client"], Rpc | "userAccess.watch">;
}

/**
 * Each live session once its connection holds user access, null while it doesn't: a user key
 * allowed after the connection opened still reaches user-only streams (ADR 0114). A Daemon
 * without enrolment has nothing to follow, so its session passes straight through.
 */
export const heldSessions = <S extends RelaySession<never>>(
  sessions: Stream.Stream<S | null>
): Stream.Stream<S | null> =>
  sessions.pipe(
    Stream.switchMap((session) =>
      session === null || !session.capabilities.includes(ENROLMENT)
        ? Stream.succeed(session)
        : session.client["userAccess.watch"]().pipe(
            Stream.map((access) => (access.standing === "held" ? session : null)),
            Stream.changes,
            // The watch ends with its connection; the next session opens another.
            Stream.catch(() => Stream.empty)
          )
    )
  );
