import type { LiveSession } from "@polaris/client";
import { Cause, Schedule, Stream } from "effect";

const ENROLMENT = "user-access.enrolment";

/** Runs only while the watch keeps failing: 1 s, doubling to a minute, and again from 1 s once it answers. */
const REOPEN = Schedule.min([Schedule.exponential("1 second"), Schedule.spaced("1 minute")]);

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
            // The Daemon's own failure reaches here as a defect, which `retry` alone lets through.
            Stream.catchCause((cause) => Stream.fail(Cause.squash(cause))),
            // A closed connection emits null next, which ends the retries with this session.
            Stream.retry(REOPEN),
            Stream.changes,
            Stream.orDie
          )
    )
  );
