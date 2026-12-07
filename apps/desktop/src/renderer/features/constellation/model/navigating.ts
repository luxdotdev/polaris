/**
 * Which Constellation a session's Output shows, and in which role (ADR 0124): the one it leads,
 * else the one it navigates. A session that is both is the Lead.
 */
import type { ConstellationState } from "@polaris/protocol";
import { Predicate } from "effect";
import type { SessionData } from "../../../store/plain.ts";
import { inMenuOrder, isLive, type Led } from "./leading.ts";

/** The fields the lookup reads; a record's `constellation` has them all. */
export interface Navigable extends Led {
  readonly navigatorSessionId?: string | null | undefined;
  /** `navigator` is recorded when a Navigator's start created the graph. */
  readonly settings?: { readonly navigator?: boolean | undefined } | undefined;
}

/** Who started a session: the Navigator starts its Lead, and the new Lead at a handover. */
export type StarterOf = (sessionId: string) => SessionData["starter"] | undefined;

/**
 * The Navigator a Constellation has or had: its live one, else, once it ended under a Navigator's
 * start, the session that started its Lead (the Daemon clears `navigatorSessionId` on release).
 */
export const navigatorOf = (c: Navigable, starterOf: StarterOf): string | null => {
  if (c.navigatorSessionId != null) return c.navigatorSessionId;

  // An agent that starts a Constellation as its Lead is the Lead's starter too, so it needs the flag.
  if (isLive(c.state) || c.settings?.navigator !== true) return null;
  const starter = starterOf(c.leadSessionId);

  return Predicate.isTagged(starter, "AgentSession") ? starter.sessionId : null;
};

/** Every Constellation this session navigates or navigated, in the selector's order. */
export const navigatedBy = <A extends Navigable>(
  all: Iterable<A>,
  sessionId: string,
  starterOf: StarterOf
): ReadonlyArray<A> =>
  inMenuOrder(
    [...all].filter((c) => c.leadSessionId !== sessionId && navigatorOf(c, starterOf) === sessionId)
  );

export type ViewerRole = "lead" | "navigator";

/** What a view may do (ADR 0124): a Navigator steers only by messaging the Lead, while it runs. */
export interface Allowed {
  /** Review Claims, dispatch, answer proposals, open a handover, act on a Loop. */
  readonly lead: boolean;
  /** Message the Lead. */
  readonly message: boolean;
}

export const allowedFor = (role: ViewerRole | undefined, state: ConstellationState): Allowed =>
  role === "navigator" ? { lead: false, message: isLive(state) } : { lead: true, message: true };
