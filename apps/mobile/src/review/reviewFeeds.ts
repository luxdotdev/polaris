/**
 * A Review's diff and Risk Summary outside React: `sync` is told the Host's live connection, the
 * session and the reviewed Turn after each render, and starts or keeps each load. A load is
 * keyed by its subject (the Turn at its after-checkpoint) and the connection's epoch, never by
 * the `live` object, which a Teammate's statement refresh replaces within one epoch.
 */
import type { DaemonClient } from "@polaris/client/rpc";
import type { AgentSession, ConnectionState, RiskSummary, Turn, TurnId } from "@polaris/protocol";
import {
  createLatest,
  type FeedState,
  feedEnd,
  feedReopen,
  feedStart,
  feedValue,
  ResourceView,
  resourceOf,
} from "@polaris/view-state";
import { Cause, Effect, Fiber, Option, Stream } from "effect";
import type { LiveHost } from "../runtime/hostConnection.ts";
import { DIFF_BROKE, RISK_BROKE, RISK_ENDED } from "./copy.ts";
import type { DiffFileInput } from "./diffRows.ts";
import type { Loaded } from "./followSession.ts";

export type Files = ReadonlyArray<DiffFileInput>;

interface Failure {
  readonly message: string;
}

export interface ReviewLoaders {
  readonly diff: (
    live: LiveHost,
    session: AgentSession,
    turn: Turn
  ) => Effect.Effect<Files, Failure>;
  /** The Turn's Risk Summary, then each change to it. */
  readonly risk: (
    client: DaemonClient,
    session: AgentSession,
    turnId: TurnId
  ) => Stream.Stream<RiskSummary, Failure>;
}

export interface ReviewInputs {
  readonly live: LiveHost | null;
  readonly connection: ConnectionState | undefined;
  readonly session: AgentSession | null;
  readonly turn: Turn | null;
}

export interface ReviewFeedsSnapshot {
  readonly diff: Loaded<Files>;
  readonly risk: Loaded<RiskSummary>;
}

const LOADING = { kind: "loading" } as const;

/**
 * What a Review shows for a feed: while the Host is away, the last value, never a failure. A feed
 * that ended cleanly before its first value reads as failed with `ended`, never as loading.
 */
export const loadedOf = <A>(view: ResourceView<A, string>, ended: string): Loaded<A> =>
  ResourceView.$match(view, {
    Loading: () => LOADING,
    Ready: ({ value }): Loaded<A> => ({ kind: "ready", value }),
    Empty: (): Loaded<A> => ({ kind: "failed", message: ended }),
    Failed: ({ error }): Loaded<A> => ({ kind: "failed", message: error }),
    Away: ({ last }) =>
      Option.match(last, {
        onNone: () => LOADING,
        onSome: (value): Loaded<A> => ({ kind: "ready", value }),
      }),
  });

/** One load: what it is of, the epoch it last ran on (null: not running), and what it has seen. */
interface Slot<A> {
  subject: string | null;
  epoch: number | null;
  feed: FeedState<A, string>;
  stop: () => void;
}

const idle = () => undefined;

const slot = <A>(): Slot<A> => ({ subject: null, epoch: null, feed: feedStart(), stop: idle });

const halt = <A>(s: Slot<A>) => {
  s.stop();
  s.stop = idle;
  s.epoch = null;
};

/** A new subject starts afresh; the same subject keeps what it had. True when it changed. */
const retarget = <A>(s: Slot<A>, subject: string | null) => {
  if (subject === s.subject) return false;

  halt(s);
  s.subject = subject;
  s.feed = feedStart();

  return true;
};

const messageOf = (cause: Cause.Cause<Failure>, broke: string) =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => broke,
    onSome: (error) => error.message,
  });

const subjectsOf = (session: AgentSession | null, turn: Turn | null) => {
  if (session === null || turn === null || turn.status === "working")
    return { diff: null, risk: null };

  const diff = `${session.id}:${turn.id}:${turn.checkpointAfter ?? ""}`;

  return { diff, risk: `${session.workspaceId}:${diff}` };
};

export const createReviewFeeds = (loaders: ReviewLoaders) => {
  const diff = slot<Files>();
  const risk = slot<RiskSummary>();
  const answers = createLatest<"diff" | "risk">();
  const listeners = new Set<() => void>();
  let connection: ConnectionState | undefined;
  let snapshot: ReviewFeedsSnapshot = { diff: LOADING, risk: LOADING };
  let resolved = { diff: diff.feed, risk: risk.feed, connection };

  const changed = () => {
    const from = { diff: diff.feed, risk: risk.feed, connection };

    if (
      from.diff === resolved.diff &&
      from.risk === resolved.risk &&
      connection === resolved.connection
    )
      return;
    resolved = from;
    snapshot = {
      diff: loadedOf(resourceOf(diff.feed, connection), DIFF_BROKE),
      risk: loadedOf(resourceOf(risk.feed, connection), RISK_ENDED),
    };

    for (const listener of listeners) listener();
  };

  const loadDiff = (live: LiveHost, session: AgentSession, turn: Turn) => {
    const ticket = answers.begin("diff");

    // A defect settles the diff as failed too: nothing stays loading once the load is over.
    const loaded = Effect.matchCause(
      Effect.suspend(() => loaders.diff(live, session, turn)),
      {
        onSuccess: (files) => feedValue(diff.feed, files),
        onFailure: (cause) => feedEnd(diff.feed, messageOf(cause, DIFF_BROKE)),
      }
    );

    void Effect.runPromise(loaded).then((feed) => {
      if (!answers.isCurrent(ticket)) return;
      diff.feed = feed;
      changed();
    });
    diff.stop = () => answers.cancel("diff");
  };

  const followRisk = (live: LiveHost, session: AgentSession, turn: Turn) => {
    const ticket = answers.begin("risk");

    const step = (next: (feed: FeedState<RiskSummary, string>) => FeedState<RiskSummary, string>) =>
      Effect.sync(() => {
        if (!answers.isCurrent(ticket)) return;
        risk.feed = next(risk.feed);
        changed();
      });

    const fiber = Effect.runFork(
      Stream.suspend(() => loaders.risk(live.client, session, turn.id)).pipe(
        Stream.runForEach((summary) => step((feed) => feedValue(feed, summary))),
        // Ended cleanly (before its first item too) or broke: either way the watch is over.
        Effect.matchCauseEffect({
          onSuccess: () => step((feed) => feedEnd(feed, null)),
          onFailure: (cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : step((feed) => feedEnd(feed, messageOf(cause, RISK_BROKE))),
        })
      )
    );

    risk.stop = () => {
      answers.cancel("risk");
      void Effect.runPromise(Fiber.interrupt(fiber));
    };
  };

  const sync = (inputs: ReviewInputs) => {
    const { live, session, turn } = inputs;
    const subjects = subjectsOf(session, turn);

    connection = inputs.connection;
    retarget(diff, subjects.diff);
    retarget(risk, subjects.risk);

    // Gone with the connection: a load's failure now is the connection's, not the Turn's.
    if (live === null) {
      halt(diff);
      halt(risk);
    } else if (session !== null && turn !== null) {
      // A Turn's diff at one checkpoint never changes: once loaded, a new epoch keeps it.
      if (diff.subject !== null && diff.epoch !== live.epoch && Option.isNone(diff.feed.value)) {
        halt(diff);
        diff.epoch = live.epoch;
        diff.feed = feedReopen(diff.feed);
        loadDiff(live, session, turn);
      }

      // The watch died with the old connection: follow again, showing the last summary meanwhile.
      if (risk.subject !== null && risk.epoch !== live.epoch) {
        halt(risk);
        risk.epoch = live.epoch;
        risk.feed = feedReopen(risk.feed);
        followRisk(live, session, turn);
      }
    }

    changed();
  };

  const dispose = () => {
    halt(diff);
    halt(risk);
    diff.subject = risk.subject = null;
  };

  return {
    sync,
    dispose,
    get: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => void listeners.delete(listener);
    },
  };
};

export type ReviewFeeds = ReturnType<typeof createReviewFeeds>;
