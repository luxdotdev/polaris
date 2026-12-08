import { Starter, type SessionId } from "@polaris/protocol";
import type { ReadModel } from "./model.ts";

/** Includes each starting ID, follows both committed links, and retains unresolved IDs. */
export function* sessionLineage(model: ReadModel, roots: Iterable<SessionId>) {
  const pending = [...roots];
  const seen = new Set<SessionId>();

  while (pending.length > 0) {
    const id = pending.pop()!;

    if (seen.has(id)) continue;
    seen.add(id);
    yield id;

    const session = model.sessions.get(id)?.session;

    if (session === undefined) continue;

    if (Starter.isAnyOf(["AgentSession"])(session.starter)) pending.push(session.starter.sessionId);

    if (session.parentSessionId !== null) pending.push(session.parentSessionId);
  }
}
