/**
 * Reads each ready agent session's latest Turn for the queue: its number, the diff's file index,
 * and the Risk Summary the Host already holds for its head, followed live. It never starts a review.
 */
import type { DaemonClient } from "@polaris/client/rpc";
import { GitDiffSpec, SessionId, SessionStreamItem, type Turn, TurnId } from "@polaris/protocol";
import { type FeedState, feedEnd, feedReopen, feedStart, feedValue } from "@polaris/view-state";
import { Cause, Effect, Fiber, Option, Stream } from "effect";
import { useCallback, useEffect, useState } from "react";
import { isReviewed, type SummarizedTurn, turnSummary } from "../../duo/turnSummary.ts";
import type { HomeHost, SessionRow } from "../../home/model/home.ts";
import type { LiveHost } from "../../runtime/hostConnection.ts";
import { useHost, useLiveHost } from "../../runtime/hosts.tsx";
import { reviewedTurn } from "../useReview.ts";
import { type QueueTurn, type TurnRisk, turnKey } from "./queue.ts";

const latestEnded = (client: DaemonClient, sessionId: string) =>
  client
    .subscribeSession({ sessionId: SessionId.make(sessionId), afterSequence: null, turnLimit: 1 })
    .pipe(
      Stream.runHead,
      Effect.map(Option.filter(SessionStreamItem.guards.Snapshot)),
      Effect.map(
        Option.map((s) =>
          reviewedTurn(
            s.turns.map((t) => t.turn),
            null
          )
        )
      ),
      Effect.map(Option.getOrNull),
      Effect.map((turn) => (turn === null || turn.status === "working" ? null : turn))
    );

/** The diff's index only; its bytes are taken so the connection lets go of them. */
const fileStats = (live: LiveHost, cwd: string, turn: Turn) =>
  Effect.gen(function* () {
    const diff = yield* live.client["git.diff"]({
      cwd,
      spec: GitDiffSpec.cases.Turn.make({
        sessionId: turn.sessionId,
        turnId: TurnId.make(turn.id),
      }),
    });

    yield* Effect.ignore(live.blobs.take(diff.blobId));
    const index = diff.fileIndex ?? [];

    return {
      count: diff.files,
      added: index.reduce((n, f) => n + f.additions, 0),
      removed: index.reduce((n, f) => n + f.deletions, 0),
    };
  }).pipe(Effect.orElseSucceed(() => null));

/** The Turn's Risk Summary, once a Reviewer has looked: the rules alone run after every Turn. */
export const cachedRisk = (
  live: Pick<LiveHost, "capabilities" | "client">,
  repo: string,
  turn: SummarizedTurn
) =>
  !live.capabilities.includes("review.latest-summary")
    ? Effect.succeed<TurnRisk>({ kind: "unreviewed" })
    : turnSummary((ref) => live.client["review.riskSummary"]({ ref }), repo, turn).pipe(
        Effect.map((summary): TurnRisk =>
          summary !== null && isReviewed(summary)
            ? { kind: "summary", summary }
            : { kind: "unreviewed" }
        ),
        Effect.catch((error) =>
          Effect.succeed<TurnRisk>({ kind: "failed", message: error.message })
        )
      );

/** What one read tells the queue: each Turn as read (null: none has ended), then its end. */
interface TurnSink {
  readonly value: (turn: QueueTurn | null) => void;
  readonly end: (error: string | null) => void;
}

/** A read or a watch that broke; the well says so rather than staying blank. */
const READ_FAILED = "Couldn’t read this turn";

const followTurn = (
  live: LiveHost,
  session: SessionRow["session"],
  repo: string,
  set: (turn: QueueTurn | null) => void
) =>
  Effect.gen(function* () {
    const turn = yield* latestEnded(live.client, session.id);

    if (turn === null) return set(null);

    const base = {
      turnId: turn.id,
      number: turn.userTurnNumber ?? turn.index + 1,
    };

    const [files, risk] = yield* Effect.all(
      [fileStats(live, session.cwd, turn), cachedRisk(live, repo, turn)],
      { concurrency: 2 }
    );

    set({ ...base, files, risk });

    if (risk.kind !== "summary") return;
    // Followed even when finished: verdicts change what is listed.
    yield* live.client["review.watchRiskSummary"]({ summaryId: risk.summary.id }).pipe(
      Stream.runForEach((summary) =>
        Effect.sync(() => set({ ...base, files, risk: { kind: "summary", summary } }))
      )
    );
  });

/** Runs one read to its end: a clean end or a failure lands in `sink`; a cleanup's interrupt doesn't. */
const readTurn = (live: LiveHost, session: SessionRow["session"], repo: string, sink: TurnSink) =>
  followTurn(live, session, repo, sink.value).pipe(
    Effect.matchCause({
      onSuccess: () => sink.end(null),
      onFailure: (cause) => (Cause.hasInterruptsOnly(cause) ? undefined : sink.end(READ_FAILED)),
    })
  );

/** Loads one row's turn into the queue; renders nothing. */
const TurnLoader = ({
  row,
  repo,
  onTurn,
}: {
  readonly row: SessionRow;
  readonly repo: string;
  readonly onTurn: (key: string, step: Step) => void;
}) => {
  const live = useLiveHost(useHost(row.hostId));
  const { session } = row;

  useEffect(() => {
    if (live === null) return;

    const key = turnKey(row);

    onTurn(key, (feed) => (feed === undefined ? feedStart() : feedReopen(feed)));

    const fiber = Effect.runFork(
      readTurn(live, session, repo, {
        value: (turn) => onTurn(key, (feed) => feedValue(feed ?? feedStart(), turn)),
        end: (error) => onTurn(key, (feed) => feedEnd(feed ?? feedStart(), error)),
      })
    );

    return () => void Effect.runPromise(Fiber.interrupt(fiber));
    // A new Turn moves turnCount; the rest of the session's changes don't need a re-read.
  }, [live, row.key, session.turnCount, repo, onTurn]);

  return null;
};

const repoOf = (hosts: ReadonlyArray<HomeHost>, row: SessionRow): string =>
  hosts
    .find((host) => host.hostId === row.hostId)
    ?.followed.state.workspaces.get(row.session.workspaceId)?.path ?? row.session.cwd;

export type TurnFeed = FeedState<QueueTurn | null, string>;

type Step = (feed: TurnFeed | undefined) => TurnFeed;

/** The queue's reads by row key, and the loaders that fill them. */
export const useQueueTurns = (hosts: ReadonlyArray<HomeHost>, rows: ReadonlyArray<SessionRow>) => {
  const [turns, setTurns] = useState<ReadonlyMap<string, TurnFeed>>(() => new Map());

  const onTurn = useCallback(
    (key: string, step: Step) => setTurns((all) => new Map(all).set(key, step(all.get(key)))),
    []
  );

  const loaders = rows.map((row) => (
    <TurnLoader key={row.key} row={row} repo={repoOf(hosts, row)} onTurn={onTurn} />
  ));

  return { turns, loaders };
};
