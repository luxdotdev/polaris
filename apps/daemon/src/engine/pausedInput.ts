/**
 * Input into a paused Constellation's workers (ENG-1806, README.md here): while the owner's pause
 * holds, only the owner starts, queues, edits or steers a worker's Turn. `sessionBoundary.ts` loads it.
 */
import type { Actor, Constellation, SessionId } from "@polaris/protocol";
import { Match } from "effect";
import { userPauseRefusal } from "../constellation/userPause.ts";
import type { ReadModel } from "../store/model.ts";
import type { ConstellationBinding } from "./constellation.inputs.ts";

const LIVE_ATTEMPT: ReadonlySet<string> = new Set(["working", "blocked", "review"]);

export interface InputSender {
  readonly actor: Actor;
  /** The calling agent, whose Actor alone reads as the user's Client. */
  readonly agentSessionId?: SessionId | undefined;
}

const session = (sessionId: SessionId): ConstellationBinding => ({ kind: "session", sessionId });

/** The sender as Constellation authority reads it: the owner is a user with no Actor. */
const bindingOf = ({ actor, agentSessionId }: InputSender): ConstellationBinding =>
  Match.value(actor).pipe(
    Match.tags({
      Client: () =>
        agentSessionId === undefined ? { kind: "user" as const } : session(agentSessionId),
      LinkedDevice: () =>
        agentSessionId === undefined ? { kind: "user" as const } : session(agentSessionId),
      AgentSession: (a) => session(a.sessionId),
    }),
    Match.orElse((other) => ({ kind: "user" as const, actor: other }))
  );

const holdsLiveAttempt = (graph: Constellation, sessionId: SessionId) =>
  LIVE_ATTEMPT.has(graph.attempts.findLast((a) => a.sessionId === sessionId)?.state ?? "");

/** Each owner's graph at its newest revision: a session may mirror one through several Attempts. */
const newest = (mirrors: ReadonlyArray<Constellation>) =>
  mirrors.filter(
    (graph) =>
      !mirrors.some(
        (other) =>
          other.id === graph.id && other.hostId === graph.hostId && other.revision > graph.revision
      )
  );

/** The Constellations `sessionId` works for: this Host's, and other owners' through `mirrors`. */
const worksFor = (
  model: ReadModel,
  sessionId: SessionId,
  mirrors: ReadonlyArray<Constellation>
): ReadonlyArray<Constellation> => {
  const own = model.sessions.get(sessionId)?.session.worker?.constellationId;
  const local = [...model.constellations.values()].map(({ graph }) => graph);

  return [...local, ...newest(mirrors)].filter(
    (graph) => graph.id === own || holdsLiveAttempt(graph, sessionId)
  );
};

/** Why `sender` may not give a worker input now: its Constellation is paused; null when it may. */
export const pausedInputRefusal = (
  model: ReadModel,
  sessionId: SessionId,
  sender: InputSender,
  mirrors: ReadonlyArray<Constellation>
): string | null => {
  const binding = bindingOf(sender);

  const held = worksFor(model, sessionId, mirrors).find(
    (graph) => userPauseRefusal(graph, binding) !== null
  );

  return held === undefined
    ? null
    : `Constellation "${held.name}" is paused: only the owner can send its workers input. Try again once it resumes.`;
};
