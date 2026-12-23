/**
 * One Turn's Review as React state, over the Host's shared connection: the session and its Turns
 * (`subscribeSession`, re-read after its events), the Turn's diff (`git.diff`, parsed by Pierre's
 * patch parser), and its Risk Summary (`review.runRiskSummary`, then followed live).
 */
import type { DaemonClient } from "@polaris/client/rpc";
import {
  type AgentSession,
  GitDiffSpec,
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
import type { DiffFileInput } from "./diffRows.ts";
import { createSessionFeed, type Loaded, type SessionView } from "./followSession.ts";
import { parsePatch } from "./patch.ts";
import { createReviewFeeds, type ReviewLoaders } from "./reviewFeeds.ts";

export type { Loaded, SessionView } from "./followSession.ts";

/** The Turn to review: the one asked for, else the latest that ended, else the latest. */
export const reviewedTurn = (turns: ReadonlyArray<Turn>, turnId: string | null): Turn | null => {
  if (turnId !== null) return turns.find((t) => t.id === turnId) ?? null;

  return [...turns].reverse().find((t) => t.status !== "working") ?? turns.at(-1) ?? null;
};

const decoder = new TextDecoder();

const loadDiff = (live: LiveHost, session: AgentSession, turn: Turn) =>
  Effect.gen(function* () {
    const diff = yield* live.client["git.diff"]({
      cwd: session.cwd,
      spec: GitDiffSpec.cases.Turn.make({ sessionId: session.id, turnId: turn.id }),
    });

    const bytes = yield* live.blobs.take(diff.blobId);
    const parsed = parsePatch(decoder.decode(bytes));
    const index = new Map((diff.fileIndex ?? []).map((f) => [f.path, f]));

    return parsed.map((file): DiffFileInput => {
      const entry = index.get(file.name);
      const counted = countLines(file.hunks);

      return {
        diff: file,
        added: entry?.additions ?? counted.added,
        removed: entry?.deletions ?? counted.removed,
      };
    });
  });

const countLines = (hunks: DiffFileInput["diff"]["hunks"]) => ({
  added: hunks.reduce((n, h) => n + h.additionLines, 0),
  removed: hunks.reduce((n, h) => n + h.deletionLines, 0),
});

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
  diff: loadDiff,
  risk:
    summaryId === null ? riskSummary : (client) => client["review.watchRiskSummary"]({ summaryId }),
});

const noSubscribe = () => () => undefined;

export interface ReviewData {
  readonly live: LiveHost | null;
  readonly session: Loaded<SessionView>;
  readonly turn: Turn | null;
  readonly diff: Loaded<ReadonlyArray<DiffFileInput>>;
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
