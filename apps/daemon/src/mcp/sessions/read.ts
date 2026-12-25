import type { AgentSession, SessionId, Turn } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import type { EventStore } from "../../store/EventStore.ts";
import type { TranscriptOptions } from "./index.ts";
import { type Numbering, transcriptText } from "./transcript.ts";

/** The newest Turns whose items a transcript in user Turns reads: one can have any number. */
const CONTINUED_LIMIT = 40;

interface Reading {
  readonly session: AgentSession;
  readonly turns: ReadonlyArray<Turn>;
  readonly upTo: number;
  readonly numbering: Numbering;
  readonly dropped?: Turn | undefined;
}

const render = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  { session, turns, upTo, numbering, dropped }: Reading
) {
  const items = yield* store.readTurnItems({ turnIds: turns.map((turn) => turn.id), upTo });
  const entries = turns.map((turn) => ({ turn, items: items.get(turn.id) ?? [] }));

  return {
    text: transcriptText(`${session.title} · ${session.harness} · ${session.state}`, entries, {
      numbering,
      dropped,
    }),
    hasContent: entries.some(
      ({ turn, items }) =>
        turn.prompt.trim() !== "" || items.some((item) => !Predicate.isTagged(item, "Reasoning"))
    ),
  };
});

/** Reads from SQL, so Turns older than the model's window come back too. */
export const readTranscript = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  sessionId: SessionId,
  options: TranscriptOptions
) {
  const model = yield* store.model;
  const session = model.sessions.get(sessionId)?.session;

  if (session === undefined) return null;

  // From Turn `since` (one-based) on: the `turns` Turns before index since - 1 + turns.
  const turns = yield* store.readTurns({
    sessionId,
    beforeIndex: options.since === null ? null : options.since - 1 + options.turns,
    limit: options.turns,
  });

  return yield* render(store, {
    session,
    turns: turns.filter((turn) => options.since === null || turn.index >= options.since - 1),
    upTo: model.sequence,
    numbering: "every",
  });
});

/** `readTranscript` in user Turns, including their continuations. */
export const readUserTranscript = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  sessionId: SessionId,
  options: TranscriptOptions
) {
  const model = yield* store.model;
  const session = model.sessions.get(sessionId)?.session;

  if (session === undefined) return null;

  const latest = session.currentUserTurn?.number ?? 0;
  const from = options.since ?? latest - options.turns + 1;

  const turns = yield* store.readTurns({
    sessionId,
    userRange: { from, before: from + options.turns },
    limit: CONTINUED_LIMIT + 1,
  });

  return yield* render(store, {
    session,
    turns: turns.slice(-CONTINUED_LIMIT),
    upTo: model.sequence,
    numbering: "user",
    dropped: turns.at(-CONTINUED_LIMIT - 1),
  });
});
