/**
 * Taking a steer back on Claude Code (ENG-1135): `cancel_async_message` drops a user message
 * still in its queue, and answers false once the message was dequeued for the model.
 */
import type { Query } from "@anthropic-ai/claude-agent-sdk";
import { Effect } from "effect";
import { HarnessError } from "../HarnessDriver.ts";
import type { SteerSent } from "./input.ts";
import type { TurnOutcome } from "./outcome.ts";

/** The request as the SDK's `Query` carries it; its types leave it out (checked with 0.3.283). */
interface CancelsMessages {
  readonly cancelAsyncMessage?: (uuid: string) => Promise<boolean | undefined>;
}

const failed = (message: string, cause?: unknown) =>
  new HarnessError({ harness: "claude", message, cause });

const cancelMessage = (query: Query, uuid: string) =>
  Effect.suspend(() => {
    // SAFETY: adds one optional member to `Query`; an SDK without it reads undefined, refused below.
    const sent = (query as Query & CancelsMessages).cancelAsyncMessage?.(uuid);

    return sent === undefined
      ? Effect.fail(failed("This Claude Code can't take a message back"))
      : Effect.tryPromise({
          try: () => sent,
          catch: (cause) => failed("Could not take the steer back", cause),
        });
  }).pipe(Effect.map((cancelled) => cancelled === true));

/** What the recall reads of the Turn in flight. */
interface RecalledTurn {
  readonly pending: Set<string>;
  readonly resultArrived: boolean;
  readonly outcome: TurnOutcome;
}

export const recallSteer = (session: {
  readonly query: Query;
  /** Steers sent that Claude Code hasn't folded in, by uuid. */
  readonly steers: Map<string, SteerSent>;
  readonly active: () => RecalledTurn | null;
  readonly endTurn: (status: TurnOutcome["status"], error: string | null) => void;
}) =>
  Effect.fn("ClaudeSession.recallSteer")(function* (steerId: string) {
    const waiting = [...session.steers].find(([, steer]) => steer.steerId === steerId);

    // Folded in already (its echo landed it), or never sent here.
    if (waiting === undefined) return false;
    const [uuid] = waiting;

    if (!(yield* cancelMessage(session.query, uuid))) return false;
    session.steers.delete(uuid);
    const turn = session.active();

    // Nothing more is owed for it: a Turn that waited only on this steer ends as it was answered.
    if (turn?.pending.delete(uuid) === true && turn.resultArrived && turn.pending.size === 0)
      session.endTurn(turn.outcome.status, turn.outcome.error);

    return true;
  });
