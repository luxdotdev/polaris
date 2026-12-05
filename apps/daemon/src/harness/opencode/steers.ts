/**
 * Polaris's own steers on OpenCode, from its inbox to the model. A steer waits in the session's
 * inbox until OpenCode delivers it (`session.inbox.delivered`); until then it can be cancelled
 * (`DELETE …/inbox/{id}`, `session.inbox.cancelled`). It shows in its Turn once delivered.
 */
import type { Attachment, TurnId } from "@polaris/protocol";
import { Deferred, Effect, Exit } from "effect";
import { HarnessError, HarnessEvent } from "../HarnessDriver.ts";
import { steerItem } from "../userMessage.ts";

interface Waiting {
  readonly turnId: TurnId;
  readonly text: string;
  readonly attachments: ReadonlyArray<Attachment>;
  /** The id `recallSteer` names it by, when the Engine gave one. */
  readonly steerId: string | undefined;
  /** When it was sent: its place in the Turn if OpenCode never says it was delivered. */
  readonly sentAt: string;
}

/** What OpenCode's inbox events tell the session about one of its items. */
export interface InboxWatcher {
  readonly delivered: (inboxId: string) => void;
  readonly cancelled: (inboxId: string) => void;
}

export class OpenCodeSteers implements InboxWatcher {
  /** Steers still in OpenCode's inbox, by inbox id. */
  private readonly waiting = new Map<string, Waiting>();
  /** Recalls waiting to hear what became of an inbox item: true when it was cancelled. */
  private readonly watchers = new Map<string, (withdrawn: boolean) => void>();

  /** `emit` stamps the item as starting now; `emitStamped` keeps the stamp it carries. */
  constructor(
    private readonly emit: (event: HarnessEvent) => void,
    private readonly emitStamped: (event: HarnessEvent) => void
  ) {}

  sent(inboxId: string, steer: Waiting) {
    this.waiting.set(inboxId, steer);
  }

  /** The prompt failed: OpenCode never had it. */
  unsent(inboxId: string) {
    this.waiting.delete(inboxId);
  }

  inboxOf(steerId: string): string | undefined {
    for (const [inboxId, steer] of this.waiting) if (steer.steerId === steerId) return inboxId;

    return undefined;
  }

  /** Calls `heard` once OpenCode says what became of the item. */
  watch(inboxId: string, heard: (withdrawn: boolean) => void) {
    this.watchers.set(inboxId, heard);
  }

  unwatch(inboxId: string) {
    this.watchers.delete(inboxId);
  }

  readonly delivered = (inboxId: string) => {
    const steer = this.waiting.get(inboxId);

    if (steer !== undefined) this.emit(this.landed(inboxId, steer));
    this.settle(inboxId, false);
  };

  readonly cancelled = (inboxId: string) => {
    this.waiting.delete(inboxId);
    this.settle(inboxId, true);
  };

  /**
   * The Turn ended: a steer OpenCode never reported delivered shows after all, placed where it
   * was sent, so the reply that answered it doesn't sort before it.
   */
  end() {
    for (const [inboxId, steer] of this.waiting) {
      const event = this.landed(inboxId, steer);

      this.emitStamped({ ...event, item: { ...event.item, startedAt: steer.sentAt } });
    }
  }

  private landed(inboxId: string, steer: Waiting) {
    this.waiting.delete(inboxId);

    return HarnessEvent.ItemCompleted({
      turnId: steer.turnId,
      item: steerItem(`steer:${inboxId}`, steer.text, steer.attachments),
    });
  }

  private settle(inboxId: string, withdrawn: boolean) {
    const heard = this.watchers.get(inboxId);

    this.watchers.delete(inboxId);
    heard?.(withdrawn);
  }
}

/** How long OpenCode has to say what a cancel did; its events follow the reply at once. */
const HEARD_WITHIN = "2 seconds";

/**
 * `recallSteer`: cancel the steer's inbox item, then hear from OpenCode's events whether it
 * was cancelled or had been delivered (the cancel itself answers 204 either way).
 */
export const recallFrom =
  (steers: OpenCodeSteers, cancel: (inboxId: string) => Effect.Effect<unknown, HarnessError>) =>
  (steerId: string): Effect.Effect<boolean, HarnessError> =>
    Effect.gen(function* () {
      const inboxId = steers.inboxOf(steerId);

      // Delivered already, or never sent from here.
      if (inboxId === undefined) return false;
      const heard = yield* Deferred.make<boolean>();
      steers.watch(inboxId, (withdrawn) => Deferred.doneUnsafe(heard, Exit.succeed(withdrawn)));

      return yield* cancel(inboxId).pipe(
        Effect.andThen(Deferred.await(heard)),
        Effect.timeoutOrElse({
          duration: HEARD_WITHIN,
          orElse: () =>
            Effect.fail(
              new HarnessError({
                harness: "opencode",
                message: "OpenCode didn't say whether it dropped the steer",
              })
            ),
        }),
        Effect.ensuring(Effect.sync(() => steers.unwatch(inboxId)))
      );
    });
