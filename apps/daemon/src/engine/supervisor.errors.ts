import type { SessionId, TurnItem } from "@polaris/protocol";
import { Predicate } from "effect";

/**
 * The Turns whose Harness recorded an Error item itself, so the Session machine adds no
 * Daemon one when the Turn fails (ENG-1154). Held per session until the Turn or Harness ends.
 */
export class HarnessErrorItems {
  private readonly turns = new Map<SessionId, Set<string>>();

  saw(sessionId: SessionId, turnId: string, item: TurnItem) {
    if (!Predicate.isTagged(item, "Error")) return;
    const turns = this.turns.get(sessionId) ?? new Set<string>();
    turns.add(turnId);
    this.turns.set(sessionId, turns);
  }

  /** Whether the Turn had one; forgets it, as the Turn has ended. */
  takeTurn(sessionId: SessionId, turnId: string): boolean {
    const turns = this.turns.get(sessionId);
    const had = turns?.delete(turnId) === true;

    if (turns?.size === 0) this.turns.delete(sessionId);

    return had;
  }

  /** Whether the Turn still in flight had one, as its Harness exits; forgets the session. */
  takeSession(sessionId: SessionId): boolean {
    const had = (this.turns.get(sessionId)?.size ?? 0) > 0;
    this.turns.delete(sessionId);

    return had;
  }
}
