/**
 * Questions to the reviewer and the reviewer's sessions they are answered in (19-5), kept outside
 * the screen: a reply lands on its own question whenever it comes, every session a question waits
 * on is followed, and the Host's Connection State decides what an unanswered question shows.
 */
import type { ConnectionState, SessionStreamItem } from "@polaris/protocol";
import {
  createMachineStore,
  type FeedState,
  feedEnd,
  feedReopen,
  feedStart,
  feedValue,
  resourceOf,
  ResourceView,
} from "@polaris/view-state";
import { Option } from "effect";
import { applySessionItem, type SessionFold } from "../../thread/fold.ts";
import { type Answer, answerOf } from "./answer.ts";
import { askMachine, type AskSnapshot, statusOf } from "./askMachine.ts";

/** A Review's questions: one Host's one Risk Summary. */
export interface AskScope {
  readonly hostId: string;
  readonly summaryId: string;
}

/** One question in a finding's thread and where its answer is. */
export interface AskEntry {
  readonly id: string;
  readonly question: string;
  readonly findingId: string;
  readonly answer: Answer;
}

export type AskReply =
  | { readonly ok: true; readonly sessionId: string; readonly turnId: string }
  | { readonly ok: false; readonly message: string };

/** Follows a session: `item` for each stream item, `end` once it stops; answers a stop. */
export type FollowSession = (
  sessionId: string,
  on: { readonly item: (item: SessionStreamItem) => void; readonly end: () => void }
) => () => void;

/** A followed session that stopped while its Host was connected: its answers won't come. */
export const SESSION_LOST = "Lost the reviewer’s session. Ask again.";

type Fold = SessionFold | null;

const scopeKey = (scope: AskScope) => `${scope.hostId}\u0000${scope.summaryId}`;

const feedKey = (hostId: string, sessionId: string) => `${hostId}\u0000${sessionId}`;

/** What an unanswered question shows: its own state, then the session it waits on. */
export const askAnswerOf = (
  snapshot: AskSnapshot,
  session: ResourceView<Fold, string> | null
): Answer => {
  const { context } = snapshot;
  const status = statusOf(snapshot);

  if (status === "answered") return { kind: "answered", text: context.text ?? "" };

  if (status === "failed") return { kind: "failed", text: context.text ?? "" };

  if (status !== "sent" || session === null) return { kind: "thinking", step: null };

  return ResourceView.$match(session, {
    Loading: (): Answer => ({ kind: "thinking", step: null }),
    Ready: ({ value }): Answer =>
      answerOf(value?.turns.find((t) => t.turn.id === context.turnId) ?? null),
    Empty: (): Answer => ({ kind: "failed", text: SESSION_LOST }),
    Failed: (): Answer => ({ kind: "failed", text: SESSION_LOST }),
    Away: (): Answer => ({ kind: "away" }),
  });
};

let counter = 0;

const newId = () => `ask-${Date.now().toString(36)}-${(counter += 1)}`;

export const createAsks = () => {
  const machines = createMachineStore(askMachine);
  const scopes = new Map<string, ReadonlyArray<string>>();
  const feeds = new Map<string, FeedState<Fold, string>>();
  const listeners = new Set<() => void>();
  let version = 0;

  const notify = () => {
    version += 1;
    listeners.forEach((listener) => listener());
  };

  machines.subscribe(notify);

  const keysOf = (scope: AskScope) => scopes.get(scopeKey(scope)) ?? [];

  /** Every question still waiting on `sessionId` takes its answer once its Turn has one. */
  const settle = (scope: AskScope, sessionId: string, fold: Fold) => {
    for (const key of keysOf(scope)) {
      const snapshot = machines.get(key);

      if (statusOf(snapshot) !== "sent" || snapshot.context.sessionId !== sessionId) continue;
      const entry = fold?.turns.find((t) => t.turn.id === snapshot.context.turnId) ?? null;
      const answer = answerOf(entry);

      if (answer.kind === "answered") machines.send(key, { type: "answered", text: answer.text });
      else if (answer.kind === "failed") machines.send(key, { type: "broke", text: answer.text });
    }
  };

  const foldOf = (hostId: string, sessionId: string): Fold =>
    Option.getOrNull(
      Option.flatMap(Option.fromNullishOr(feeds.get(feedKey(hostId, sessionId))), (f) => f.value)
    );

  const ask = (
    scope: AskScope,
    findingId: string,
    question: string,
    request: () => Promise<AskReply>
  ) => {
    const key = `${scopeKey(scope)}\u0000${newId()}`;

    scopes.set(scopeKey(scope), [...keysOf(scope), key]);
    machines.send(key, { type: "ask", question, findingId });

    void request().then((reply) => {
      if (!reply.ok) return void machines.send(key, { type: "refused", message: reply.message });
      machines.send(key, { type: "sent", sessionId: reply.sessionId, turnId: reply.turnId });
      settle(scope, reply.sessionId, foldOf(scope.hostId, reply.sessionId));
    });
  };

  /** The sessions this scope's questions still wait on, each once, in a stable order. */
  const following = (scope: AskScope): ReadonlyArray<string> =>
    [
      ...new Set(
        keysOf(scope).flatMap((key) => {
          const snapshot = machines.get(key);

          return statusOf(snapshot) === "sent" && snapshot.context.sessionId !== null
            ? [snapshot.context.sessionId]
            : [];
        })
      ),
    ].sort();

  /** Follows one session for this scope; a session followed before keeps what it had. */
  const follow = (scope: AskScope, sessionId: string, subscribe: FollowSession) => {
    const key = feedKey(scope.hostId, sessionId);
    const before = feeds.get(key);
    let open = true;
    let fold: Fold = null;

    feeds.set(key, before === undefined ? feedStart() : feedReopen(before));
    notify();

    const stop = subscribe(sessionId, {
      item: (item) => {
        if (!open) return;
        fold = applySessionItem(fold, item);
        feeds.set(key, feedValue(feeds.get(key) ?? feedStart(), fold));
        settle(scope, sessionId, fold);
        notify();
      },
      end: () => {
        if (!open) return;
        open = false;
        feeds.set(key, feedEnd(feeds.get(key) ?? feedStart(), SESSION_LOST));
        notify();
      },
    });

    return () => {
      open = false;
      stop();
    };
  };

  const entries = (scope: AskScope, connection: ConnectionState | undefined): AskEntry[] =>
    keysOf(scope).map((key) => {
      const snapshot = machines.get(key);
      const { sessionId } = snapshot.context;
      const feed = sessionId === null ? undefined : feeds.get(feedKey(scope.hostId, sessionId));

      return {
        id: key,
        question: snapshot.context.question,
        findingId: snapshot.context.findingId,
        answer: askAnswerOf(
          snapshot,
          sessionId === null ? null : resourceOf(feed ?? feedStart(), connection)
        ),
      };
    });

  return {
    ask,
    follow,
    following,
    entries,
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => void listeners.delete(listener);
    },
    version: () => version,
  };
};

export type Asks = ReturnType<typeof createAsks>;

/** The running app's questions. */
export const asks = createAsks();
