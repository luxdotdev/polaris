/**
 * One Turn's Review as React state, over the Host's shared connection: the session and its Turns
 * (`subscribeSession`, re-read after its events), the Turn's diff (`turnDiff.ts`), and its Risk Summary (`review.runRiskSummary`, then followed live).
 */
import type { DaemonClient } from "@polaris/client/rpc";
import {
  type AgentSession,
  ReviewSubject,
  type RiskSummary,
  type RiskSummaryId,
  type Turn,
  type TurnId,
} from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { HostConnection, LiveHost } from "../runtime/hostConnection.ts";
import { useLiveHost } from "../runtime/hosts.tsx";
import { createSessionFeed, type Loaded, type SessionView } from "./followSession.ts";
import { createReviewFeeds, type ReviewLoaders } from "./reviewFeeds.ts";
import { loadTurnDiff, type TurnDiff } from "./turnDiff.ts";

export type { Loaded, SessionView } from "./followSession.ts";

/** The Turn to review: the one asked for, else the latest that ended, else the latest. */
export const reviewedTurn = (turns: ReadonlyArray<Turn>, turnId: string | null): Turn | null => {
  if (turnId !== null) return turns.find((t) => t.id === turnId) ?? null;

  return [...turns].reverse().find((t) => t.status !== "working") ?? turns.at(-1) ?? null;
};

/** Run, then followed even when finished: verdicts and follow-ups still change it. */
const riskSummary = (client: DaemonClient, session: AgentSession, turnId: TurnId) =>
  Stream.unwrap(
    Effect.map(
      client["review.runRiskSummary"]({
        workspaceId: session.workspaceId,
        subject: ReviewSubject.cases.SessionTurns.make({
          sessionId: session.id,
          firstTurnId: turnId,
          lastTurnId: turnId,
        }),
        checkoutId: null,
        since: null,
        refresh: false,
        context: null,
      }),
      (first) =>
        Stream.concat(
          Stream.make(first),
          client["review.watchRiskSummary"]({ summaryId: first.id })
        )
    )
  );

/** With `summaryId`, follows that Risk Summary and never starts one. */
export const loadersOf = (summaryId: RiskSummaryId | null): ReviewLoaders => ({
  diff: (live, session, turn) =>
    loadTurnDiff(live, { cwd: session.cwd, sessionId: session.id, turnId: turn.id }),
  risk:
    summaryId === null ? riskSummary : (client) => client["review.watchRiskSummary"]({ summaryId }),
});

const noSubscribe = () => () => undefined;

export interface ReviewData {
  readonly live: LiveHost | null;
  readonly session: Loaded<SessionView>;
  readonly turn: Turn | null;
  readonly diff: Loaded<TurnDiff>;
  readonly risk: Loaded<RiskSummary>;
}

export const useReview = (
  connection: HostConnection | null,
  sessionId: string,
  turnId: string | null,
  /** The Risk Summary to follow, fixed for the mount; null runs the Turn's. */
  summaryId: RiskSummaryId | null = null
): ReviewData => {
  const live = useLiveHost(connection);
  const [sessions] = useState(() => createSessionFeed());
  const [feeds] = useState(() => createReviewFeeds(loadersOf(summaryId)));
  const subscribe = connection?.subscribe ?? noSubscribe;
  const state = useSyncExternalStore(subscribe, () => connection?.status().state);
  // A Teammate's statement refresh replaces `live` but keeps its client: no resubscribe.
  const client = live?.client ?? null;
  const hostId = connection?.hostId ?? null;

  useEffect(() => {
    sessions.sync(client, hostId, sessionId);
  }, [sessions, client, hostId, sessionId]);

  useEffect(() => () => sessions.dispose(), [sessions]);

  // Another Host or session reads as loading from its first render, never as the last one.
  const session = useSyncExternalStore(
    sessions.subscribe,
    useCallback(() => sessions.get(hostId, sessionId), [sessions, hostId, sessionId])
  );

  const view = session.kind === "ready" ? session.value : null;

  const turn = useMemo(
    () => (view === null ? null : reviewedTurn(view.turns, turnId)),
    [view, turnId]
  );

  useEffect(() => {
    feeds.sync({ live, connection: state, session: view?.session ?? null, turn });
  }, [feeds, live, state, view, turn]);

  useEffect(() => () => feeds.dispose(), [feeds]);

  const { diff, risk } = useSyncExternalStore(feeds.subscribe, feeds.get);

  return { live, session, turn, diff, risk };
};
