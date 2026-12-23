/**
 * One Agent Session in detail: its Turns with their items, its pending
 * approvals, and the text still streaming into items in progress, folded from
 * `subscribeSession`. A Snapshot resets it.
 */
import {
  type ApprovalRequest,
  DomainEvent,
  type Sequence,
  type SessionStreamItem,
  Turn,
  type TurnItem,
  watchTriggered,
} from "@polaris/protocol";
import { Match } from "effect";
import { eventSessionId, foldSessionFields, type Session } from "./sessionFields.ts";

export interface TurnEntry {
  readonly turn: Turn;
  /** Completed items, in completion order. */
  readonly items: ReadonlyArray<TurnItem>;
}

/** Text arriving for an item that hasn't completed yet. */
export interface StreamingText {
  readonly turnId: string;
  readonly itemId: string;
  readonly field: "text" | "output";
  readonly text: string;
}

export interface SessionView {
  readonly hostId: string;
  /** False while the SDK reconnects; the rest is as last seen. */
  readonly connected: boolean;
  readonly session: Session;
  /** Oldest first. The Snapshot holds the latest `turnLimit` Turns. */
  readonly turns: ReadonlyArray<TurnEntry>;
  readonly pendingApprovals: ReadonlyArray<ApprovalRequest>;
  readonly streaming: ReadonlyArray<StreamingText>;
}

export interface SessionState {
  readonly sequence: Sequence;
  readonly synchronized: boolean;
  readonly session: Session;
  readonly turns: ReadonlyArray<TurnEntry>;
  readonly pendingApprovals: ReadonlyArray<ApprovalRequest>;
  readonly streaming: ReadonlyArray<StreamingText>;
}

type Fold = (state: SessionState) => SessionState;

const unchanged: Fold = (state) => state;

const withTurn =
  (turnId: string, change: (entry: TurnEntry) => TurnEntry): Fold =>
  (state) => ({
    ...state,
    turns: state.turns.map((entry) => (entry.turn.id === turnId ? change(entry) : entry)),
  });

const patchTurn = (turn: Turn, changes: Partial<typeof Turn.Type>): Turn =>
  new Turn(Object.assign({}, turn, changes));

const onTurnEntry = (turnId: string, change: (turn: Turn) => Partial<typeof Turn.Type>): Fold =>
  withTurn(turnId, (entry) => ({
    ...entry,
    turn: patchTurn(entry.turn, change(entry.turn)),
  }));

const withoutRequest =
  (requestId: string): Fold =>
  (state) => ({
    ...state,
    pendingApprovals: state.pendingApprovals.filter((request) => request.id !== requestId),
  });

const startTurn =
  (turn: Turn, actor: Turn["actor"]): Fold =>
  (state) => {
    const opened = foldSessionFields(
      state.session,
      DomainEvent.cases.TurnStarted.make({ turn }),
      turn.startedAt
    ).currentUserTurn;

    const kept = patchTurn(turn, {
      userTurnNumber: opened?.number ?? turn.userTurnNumber,
      actor: actor ?? turn.actor,
    });

    return {
      ...state,
      turns: [
        ...state.turns.filter((entry) => entry.turn.id !== turn.id),
        { turn: kept, items: [] },
      ],
    };
  };

/**
 * The end's Turn, keeping what only the feed's earlier events said. Its reply preview is the
 * Daemon's final one; the known one may be a Snapshot's, from an earlier reply of the Turn.
 */
const endedTurn = (turn: Turn, known: Turn): Turn =>
  patchTurn(turn, {
    userTurnNumber: known.userTurnNumber ?? turn.userTurnNumber,
    replyPreview: watchTriggered(turn.trigger) ? null : (turn.replyPreview ?? known.replyPreview),
    checkpointAfterCommit:
      turn.checkpointAfterCommit ??
      (known.checkpointAfter === turn.checkpointAfter ? known.checkpointAfterCommit : null),
    actor: known.actor ?? turn.actor,
  });

const completeItem =
  (turnId: string, item: TurnItem): Fold =>
  (state) => ({
    ...withTurn(turnId, (entry) => ({
      ...entry,
      items: [...entry.items.filter((done) => done.id !== item.id), item],
    }))(state),
    streaming: state.streaming.filter((live) => live.itemId !== item.id),
  });

const recordCheckpoint = (turnId: string, ref: string, commit: string): Fold => {
  if (ref.endsWith("/before")) return onTurnEntry(turnId, () => ({ checkpointBefore: ref }));

  return ref.endsWith("/after")
    ? onTurnEntry(turnId, () => ({ checkpointAfter: ref, checkpointAfterCommit: commit }))
    : unchanged;
};

/** What an event changes beyond the session's own fields (`sessionFields.ts`). */
const foldTurns = (event: DomainEvent): Fold =>
  Match.value(event).pipe(
    Match.tags({
      TurnStarted: ({ turn, actor }) => startTurn(turn, actor),
      // A Subagent's own items stay out of the Turn's.
      TurnItemCompleted: ({ turnId, item, subagentId }) =>
        subagentId === null ? completeItem(turnId, item) : unchanged,
      TurnEnded:
        ({ turn }): Fold =>
        (state) => ({
          ...withTurn(turn.id, (entry) => ({ ...entry, turn: endedTurn(turn, entry.turn) }))(state),
          streaming: state.streaming.filter((live) => live.turnId !== turn.id),
        }),
      InterruptRequested: ({ turnId, requestedAt }) =>
        onTurnEntry(turnId, (turn) =>
          turn.status === "working" && turn.interruptRequestedAt == null
            ? { interruptRequestedAt: requestedAt }
            : {}
        ),
      InterruptUnconfirmed: ({ turnId, at }) =>
        onTurnEntry(turnId, (turn) =>
          turn.status === "working" ? { interruptUnconfirmedAt: at } : {}
        ),
      CheckpointRecorded: ({ turnId, ref, commit }) => recordCheckpoint(turnId, ref, commit),
      ApprovalRequested:
        ({ request }): Fold =>
        (state) => ({
          ...state,
          pendingApprovals: [...withoutRequest(request.id)(state).pendingApprovals, request],
        }),
      ApprovalResolved: ({ requestId }) => withoutRequest(requestId),
      ApprovalWithdrawn: ({ requestId }) => withoutRequest(requestId),
    }),
    Match.orElse(() => unchanged)
  );

const fold = (state: SessionState, event: DomainEvent, at: string): SessionState => {
  // Session feeds carry only their session's events; this guards a stray one.
  if (eventSessionId(event) !== state.session.id) return state;

  const session = foldSessionFields(state.session, event, at, {
    latestTurnId: state.turns.at(-1)?.turn.id,
    acceptedUserTurn: (turnId) =>
      state.turns.find((entry) => entry.turn.id === turnId)?.turn.userTurnNumber,
  });

  return { ...foldTurns(event)(state), session };
};

const appendDelta =
  (delta: Omit<StreamingText, "text"> & { readonly text: string }): Fold =>
  (state) => {
    const existing = state.streaming.find(
      (live) => live.itemId === delta.itemId && live.field === delta.field
    );

    return {
      ...state,
      streaming:
        existing === undefined
          ? [...state.streaming, delta]
          : state.streaming.map((live) =>
              live === existing ? { ...live, text: live.text + delta.text } : live
            ),
    };
  };

/** Applies one item of a session's feed; null before the first Snapshot. */
export const applySessionItem = (
  state: SessionState | null,
  item: SessionStreamItem
): SessionState | null =>
  Match.value(item).pipe(
    Match.tagsExhaustive({
      Snapshot: (snapshot): SessionState => ({
        sequence: snapshot.sequence,
        synchronized: false,
        session: snapshot.session,
        turns: snapshot.turns.map((detail) => ({ turn: detail.turn, items: detail.items })),
        pendingApprovals: snapshot.pendingApprovals,
        streaming: [],
      }),
      Event: ({ envelope }) => {
        if (state === null || envelope.sequence <= state.sequence) return state;
        const next = fold(state, envelope.event, envelope.occurredAt);

        return { ...next, sequence: envelope.sequence };
      },
      Delta: ({ turnId, itemId, field, text, subagentId }) =>
        state === null || subagentId !== null
          ? state
          : appendDelta({ turnId, itemId, field, text })(state),
      ItemProgress: () => state,
      AsideDelta: () => state,
      SessionAttention: () => state,
      Synchronized: ({ sequence }) =>
        state === null ? null : { ...state, sequence, synchronized: true },
    })
  );

export const sessionView = (
  state: SessionState,
  hostId: string,
  connected: boolean
): SessionView => ({
  hostId,
  connected,
  session: state.session,
  turns: state.turns,
  pendingApprovals: state.pendingApprovals,
  streaming: state.streaming,
});
