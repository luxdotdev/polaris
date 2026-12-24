/**
 * A thread's sharing (DESIGN.md "Shared Sessions", SS6): who is looking and as what, who is
 * watching now, the Comment being written, and the Comment commands, sent over the thread's
 * connection. Nothing shows in a session that was never shared (rule/solo-is-unchanged).
 */
import {
  Command,
  type Comment,
  type ConstellationId,
  type SessionId,
  type Share,
  type SharePresenceEntry,
  ShareTarget,
  type TurnId,
} from "@polaris/protocol";
import { Effect, Fiber, Predicate, Stream } from "effect";
import { useCallback, useEffect, useMemo, useState } from "react";
import { harnessName } from "../home/model/format.ts";
import type { HostConnection, LiveHost } from "../runtime/hostConnection.ts";
import { useLiveHost } from "../runtime/hosts.tsx";
import type { SessionFold } from "../thread/fold.ts";
import { newCommandId } from "../thread/source.ts";
import { addComment, resolveComment, sendComments } from "./commands.ts";
import {
  type CommentTarget,
  commentKeyOf,
  postComment,
  sendBatch,
  targetAfter,
} from "./commenting.ts";
import { readMembership, sharedConstellations } from "./membership.ts";
import { sessionRole } from "./roles.ts";
import { useShared } from "./SharedProvider.tsx";
import { type QueueView, queueView } from "./queue.ts";
import {
  OWNER,
  sendsTurns,
  showsSharing,
  turnNumberOf,
  unsentComments,
  type Viewer,
} from "./model.ts";

export type { CommentTarget } from "./commenting.ts";

/** Which Comments the sheet lists: a message's, or the line threads of a step's files. */
export type CommentsOpen =
  | { readonly kind: "message"; readonly messageId: string; readonly target: CommentTarget }
  | {
      readonly kind: "step";
      readonly turnId: string;
      readonly paths: ReadonlyArray<string>;
      readonly label: string;
    };

/** What the thread's rows need to show and start Comments. */
export interface RowSharing {
  readonly viewer: Viewer;
  readonly comments: ReadonlyArray<Comment>;
  readonly turnNumber: (turnId: string | null | undefined) => number | null;
  /** "Claude Code", in "on Claude Code's message". */
  readonly harness: string;
  readonly onComment: (target: CommentTarget) => void;
  readonly onOpen: (open: CommentsOpen) => void;
}

export interface SharedThread {
  readonly viewer: Viewer;
  /** False in a session never shared: the thread draws as it always has. */
  readonly shown: boolean;
  readonly presence: ReadonlyArray<SharePresenceEntry>;
  /** For `Row`; undefined while nothing is shared. */
  readonly rows: RowSharing | undefined;
  readonly target: CommentTarget | null;
  readonly setTarget: (target: CommentTarget | null) => void;
  readonly opened: CommentsOpen | null;
  readonly setOpened: (open: CommentsOpen | null) => void;
  /** Comments neither sent nor resolved, when this viewer may send them as a Turn. */
  readonly sendable: ReadonlyArray<Comment>;
  /** The key of `target`'s Comment in the post store (`commenting.ts`). */
  readonly commentKey: (target: CommentTarget) => string;
  /** Posts once; the composer closes when the Host takes it, if still on `target`. */
  readonly comment: (target: CommentTarget, body: string) => Promise<void>;
  /** Resolves with the Host's refusal, or null. */
  readonly resolve: (comment: Comment, resolve: boolean) => Promise<string | null>;
  /** The key of this session's send in the send store. */
  readonly sendKey: string;
  /** Sends `sendable` as one Turn, once at a time. */
  readonly send: () => Promise<void>;
  /** The session's queued Turns (ENG-941), and the queue's commands. */
  readonly queue: QueueView;
  readonly cancelQueued: (turnId: TurnId) => Promise<string | null>;
  readonly editQueued: (turnId: TurnId, prompt: string) => Promise<string | null>;
  readonly resumeQueue: () => Promise<string | null>;
}

const NO_COMMENTS: ReadonlyArray<Comment> = [];

/** Who has the session open, while the Host serves Shares. */
const usePresence = (connection: HostConnection | null, sessionId: SessionId) => {
  const live = useLiveHost(connection);
  const [presence, setPresence] = useState<ReadonlyArray<SharePresenceEntry>>([]);
  const serves = live?.capabilities.includes("shares") ?? false;

  useEffect(() => {
    if (live === null || !serves) return;

    const fiber = Effect.runFork(
      live.client["shares.watchPresence"]({
        target: ShareTarget.cases.Session.make({ sessionId }),
      }).pipe(
        Stream.runForEach((entries) => Effect.sync(() => setPresence(entries))),
        Effect.ignore
      )
    );

    return () => void Effect.runFork(Fiber.interrupt(fiber));
  }, [live, serves, sessionId]);

  return presence;
};

const NO_SHARES: ReadonlyArray<Share> = [];

/** The Shares the Host last said, kept while it is away so the thread's role doesn't change. */
const useToldShares = (hostKey: string, live: LiveHost | null) => {
  const [told, setTold] = useState({ hostKey, shares: live?.shares ?? NO_SHARES });

  if (live !== null && (told.shares !== live.shares || told.hostKey !== hostKey))
    setTold({ hostKey, shares: live.shares });

  return live?.shares ?? (told.hostKey === hostKey ? told.shares : NO_SHARES);
};

/**
 * The Constellation the session belongs to, null until known. Read again on each connection, change
 * of Shares and new Turn, since the owner may hand its lead to another session.
 */
const useMembership = (
  live: LiveHost | null,
  shares: ReadonlyArray<Share>,
  sessionId: SessionId,
  fold: SessionFold | null
): ConstellationId | null => {
  const [read, setRead] = useState<{
    readonly sessionId: SessionId;
    readonly constellationId: ConstellationId | null;
  } | null>(null);

  const constellations = useMemo(() => sharedConstellations(shares), [shares]);
  const loaded = fold !== null;
  const worker = fold?.session.worker ?? null;
  const lastTurn = fold?.turns.at(-1)?.turn.id;

  useEffect(() => {
    if (live === null || !loaded || constellations.length === 0) return;

    const fiber = Effect.runFork(
      readMembership(live.client, constellations, sessionId, worker).pipe(
        Effect.map((constellationId) => setRead({ sessionId, constellationId }))
      )
    );

    return () => void Effect.runFork(Fiber.interrupt(fiber));
  }, [live, constellations, loaded, sessionId, worker, lastTurn]);

  return read !== null && read.sessionId === sessionId ? read.constellationId : null;
};

export const useSharedThread = (
  connection: HostConnection | null,
  sessionId: SessionId,
  fold: SessionFold | null
): SharedThread => {
  const live = useLiveHost(connection);
  const teammate = connection?.teammate ?? null;
  const { accepted } = useShared();
  const hostKey = connection?.hostId ?? "";

  const shares = useToldShares(hostKey, live);
  const constellationId = useMembership(live, shares, sessionId, fold);
  const role = sessionRole({ sessionId, constellationId }, shares, accepted, hostKey);

  const viewer = useMemo(
    (): Viewer =>
      teammate === null
        ? OWNER
        : { kind: "teammate", personId: teammate.personId, role, ownerName: teammate.ownerName },
    [teammate, role]
  );

  const presence = usePresence(connection, sessionId);
  const [target, setTarget] = useState<CommentTarget | null>(null);
  const [opened, setOpened] = useState<CommentsOpen | null>(null);
  const comments = fold?.comments ?? NO_COMMENTS;
  const turns = fold?.turns;

  const shown =
    showsSharing(viewer, turns ?? [], comments) ||
    presence.some((entry) => Predicate.isTagged(entry.actor, "Teammate"));

  const dispatch = useCallback(
    async (command: Command): Promise<string | null> => {
      if (connection === null) return "This host isn't connected";

      return connection
        .run((client) =>
          client.dispatch({ commandId: newCommandId(), command }).pipe(
            Effect.match({
              onFailure: (error) => error.message,
              onSuccess: () => null,
            })
          )
        )
        .catch(() => `${connection.name} isn't connected`);
    },
    [connection]
  );

  const turnNumber = useMemo(() => turnNumberOf(turns ?? []), [turns]);
  const harness = harnessName(fold?.session.harness ?? "the agent");

  const rows = useMemo(
    (): RowSharing | undefined =>
      shown
        ? { viewer, comments, turnNumber, harness, onComment: setTarget, onOpen: setOpened }
        : undefined,
    [shown, viewer, comments, turnNumber, harness]
  );

  const scope = `${connection?.hostId ?? ""}/${sessionId}`;
  const sendable = shown && sendsTurns(viewer) ? unsentComments(comments) : NO_COMMENTS;

  return {
    viewer,
    shown,
    presence,
    rows,
    target,
    setTarget,
    opened,
    setOpened,
    sendable,
    commentKey: (on) => commentKeyOf(scope, on),
    comment: (on, body) =>
      postComment(
        commentKeyOf(scope, on),
        () => dispatch(addComment(sessionId, on.anchor, body)),
        (sent) => setTarget((now) => targetAfter(scope, now, sent))
      ),
    resolve: (comment, resolve) => dispatch(resolveComment(comment, resolve)),
    sendKey: scope,
    send: async () => {
      await sendBatch(
        scope,
        sendable.map((each) => each.id),
        () => dispatch(sendComments(sessionId, sendable))
      );
    },
    queue: queueView(fold),
    cancelQueued: (turnId) => dispatch(Command.cases.CancelQueuedTurn.make({ sessionId, turnId })),
    editQueued: (turnId, prompt) =>
      dispatch(Command.cases.EditQueuedTurn.make({ sessionId, turnId, prompt })),
    resumeQueue: () => dispatch(Command.cases.ResumeQueue.make({ sessionId })),
  };
};
