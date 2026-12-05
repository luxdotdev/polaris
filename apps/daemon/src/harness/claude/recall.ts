/**
 * Taking a steer back on Claude Code (ENG-1135): `cancel_async_message` drops a user message
 * still in its queue, and answers false once the message was dequeued for the model.
 */
import type { Query } from "@anthropic-ai/claude-agent-sdk";
import { type Duration, Effect } from "effect";
import { TurnItem } from "@polaris/protocol";
import { HarnessError, HarnessEvent } from "../HarnessDriver.ts";
import { steerItem } from "../userMessage.ts";
import type { SteerSent } from "./input.ts";
import type { TurnOutcome } from "./outcome.ts";

/** The request as the SDK's `Query` carries it; its types leave it out (checked with 0.3.283). */
interface CancelsMessages {
  readonly cancelAsyncMessage?: (uuid: string) => Promise<boolean | undefined>;
}

const failed = (message: string, cause?: unknown) =>
  new HarnessError({ harness: "claude", message, cause });

/** How long Claude Code has to answer the cancel before the recall gives up on it. */
const ANSWERED_WITHIN: Duration.Input = "2 seconds";

export interface RecallOptions {
  /** The bound on Claude Code's answer to a cancel; injectable for tests. Default 2 seconds. */
  readonly recallWithin?: Duration.Input;
}

/** Shown under a steer Claude Code dropped once the recall had already answered taken-in. */
const DROPPED_LATE =
  "Claude Code dropped this steer after Polaris stopped waiting for its answer. It never reached the model.";

/** The steer's text and files stay in its Turn, as a refused steer's do, with what happened. */
const droppedLate = (uuid: string, steer: SteerSent) =>
  [
    steerItem(`dropped:${uuid}`, steer.text, steer.attachments),
    TurnItem.cases.Error.make({ id: `drop:${uuid}`, message: DROPPED_LATE }),
  ].map((item) => HarnessEvent.ItemCompleted({ turnId: steer.turnId, item }));

/** What the recall reads of the Turn in flight. */
interface RecalledTurn {
  readonly pending: Set<string>;
  readonly resultArrived: boolean;
  readonly outcome: TurnOutcome;
}

export const recallSteer = (
  session: {
    readonly query: Query;
    /** Steers sent that Claude Code hasn't folded in, by uuid. */
    readonly steers: Map<string, SteerSent>;
    readonly active: () => RecalledTurn | null;
    readonly emit: (event: HarnessEvent) => void;
    readonly endTurn: (status: TurnOutcome["status"], error: string | null) => void;
  },
  options: RecallOptions = {}
) => {
  /** Claude Code dropped it: a Turn that waited only on this steer ends as it was answered. */
  const release = (uuid: string, how: "withdrawn" | "late") => {
    const steer = session.steers.get(uuid);

    if (steer === undefined) return;
    session.steers.delete(uuid);

    // The client was told taken-in and let go of the text: the Turn keeps it.
    if (how === "late") droppedLate(uuid, steer).forEach(session.emit);
    const turn = session.active();

    if (turn?.pending.delete(uuid) === true && turn.resultArrived && turn.pending.size === 0)
      session.endTurn(turn.outcome.status, turn.outcome.error);
  };

  return Effect.fn("ClaudeSession.recallSteer")(function* (steerId: string) {
    const waiting = [...session.steers].find(([, steer]) => steer.steerId === steerId);

    // Folded in already (its echo landed it), or never sent here.
    if (waiting === undefined) return false;
    const [uuid] = waiting;
    // SAFETY: adds one optional member to `Query`; an SDK without it reads undefined, refused below.
    const sent = (session.query as Query & CancelsMessages).cancelAsyncMessage?.(uuid);

    if (sent === undefined) return yield* failed("This Claude Code can't take a message back");
    const dropped = sent.then((cancelled) => cancelled === true);

    // The recall answered taken-in without Claude Code's answer: a drop that follows is recorded.
    const watchLate = Effect.sync(() => {
      dropped.then(
        (gone) => gone && release(uuid, "late"),
        () => undefined
      );
    });

    const answer = Effect.tryPromise({
      try: () => dropped,
      catch: (cause) => failed("Could not take the steer back", cause),
    }).pipe(
      Effect.timeoutOrElse({
        duration: options.recallWithin ?? ANSWERED_WITHIN,
        orElse: () =>
          Effect.logWarning(
            "Claude Code didn't answer the cancel; the steer counts as taken in"
          ).pipe(Effect.andThen(watchLate), Effect.as(false)),
      }),
      Effect.onInterrupt(() => watchLate)
    );

    // Deciding and releasing are one step, so an interrupt can't land between them.
    return yield* Effect.uninterruptibleMask((restore) =>
      restore(answer).pipe(
        Effect.tap((gone) => Effect.sync(() => gone && release(uuid, "withdrawn")))
      )
    );
  });
};
