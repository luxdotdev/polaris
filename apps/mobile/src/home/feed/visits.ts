/**
 * An intentional visit (ADR 0140): an Unseen session that stayed in view about 5 seconds is
 * marked seen on its Host, so Finished clears on every Client.
 */
import { Command, SessionId } from "@polaris/protocol";
import type { Route } from "../../navigation/route.ts";
import type { HomeHost } from "../model/home.ts";

/** A visit counts once the session stayed in view this long, as in the Desktop App. */
export const INTENTIONAL_VISIT_MS = 5000;

/** An Unseen session on screen; a later `since` is a newer Turn, and needs its own visit. */
export interface UnseenInView {
  readonly hostId: string;
  readonly sessionId: string;
  readonly since: string;
}

/**
 * The Unseen session the user is looking at, or null: nothing is in view while the app is not in
 * front, and a Host that is away can't take the mark.
 */
export const unseenInView = (
  hosts: ReadonlyArray<Pick<HomeHost, "hostId" | "connection" | "followed">>,
  front: Route,
  active: boolean
): UnseenInView | null => {
  if (!active || front.screen !== "thread") return null;
  const { hostId, sessionId } = front;
  const host = hosts.find((h) => h.hostId === hostId && h.connection === "connected");
  const since = host?.followed.state.sessions.get(sessionId)?.unseenSince ?? null;

  return since === null ? null : { hostId, sessionId, since };
};

export type Schedule = (run: () => void, delayMs: number) => () => void;

/** Marks `unseen` seen once it has stayed in view for a visit; returns what ends the stay early. */
export const stay = (
  unseen: Pick<UnseenInView, "sessionId" | "since">,
  send: (command: Command) => void,
  schedule: Schedule
): (() => void) =>
  schedule(
    () => send(Command.cases.MarkSessionSeen.make({ sessionId: SessionId.make(unseen.sessionId) })),
    INTENTIONAL_VISIT_MS
  );
