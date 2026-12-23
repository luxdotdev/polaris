import { Match, Predicate } from "effect";
import type { ConstellationEvent } from "../../../protocol/src/constellation/events.ts";

/** Whether an event wakes the attached Navigator; the spec counts these in `navSignal`. */
const signals = (event: ConstellationEvent) =>
  Match.value(event).pipe(
    Match.tags({
      LeadChanged: () => true,
      LeadHandoverRequested: () => true,
      LoopStopped: () => true,
      QuestionEscalated: () => true,
      ClaimHandedUp: () => true,
      LoopHandedUp: () => true,
      OperatorMessageSent: ({ target }) => Predicate.isTagged(target, "Navigator"),
    }),
    Match.orElse(() => false)
  );

/**
 * The revisions of the signals still owed to the Navigator. The spec only counts signals, so the
 * mapper checks that a page names ones that exist and are pending.
 */
export class OwedSignals {
  private readonly revisions = new Set<number>();
  /** The signal that relayed each Harness question, by request. */
  private readonly questions = new Map<string, number>();

  observe(event: ConstellationEvent, attached: boolean) {
    Match.value(event).pipe(
      Match.tag("NavigatorAttached", () => this.revisions.clear()),
      Match.tag("NavigatorReleased", ({ finalWatch }) => {
        if (finalWatch !== true) this.revisions.clear();
      }),
      Match.orElse(() => {
        if (attached && signals(event)) this.revisions.add(event.revision);
      })
    );

    if (Predicate.isTagged(event, "OperatorMessageSent") && event.harnessRequestId !== undefined)
      this.questions.set(event.harnessRequestId, event.revision);
  }

  /** The still owed signal of a Harness question that settled, no longer owed from here. */
  withdraw(requestId: string) {
    const revision = this.questions.get(requestId);
    this.questions.delete(requestId);

    return revision !== undefined && this.revisions.delete(revision) ? revision : null;
  }

  /** Each revision is owed, and named once. */
  owes(selected: ReadonlyArray<number>) {
    return (
      new Set(selected).size === selected.length &&
      selected.every((revision) => this.revisions.has(revision))
    );
  }

  /** A receipt without a page, from an older log, covers everything. */
  cover(selected: ReadonlyArray<number> = [...this.revisions]) {
    for (const revision of selected) this.revisions.delete(revision);
  }
}
