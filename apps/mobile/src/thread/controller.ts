/**
 * One open thread, outside React: folds the session's feed, follows its
 * cached findings, syncs the composer's draft (F3's DraftSync), reports the
 * read position, holds queued follow-ups until the Turn in flight ends, and keeps a
 * Turn sent while the Host is away until it is back (`sends.ts`).
 * The screen reads it with `useSyncExternalStore`.
 */
import {
  applyContinuity,
  type ContinuityState,
  DRAFT_SAVE_DELAY_MS,
  type DraftStatus,
  type DraftSync,
  emptyContinuity,
  makeDraftSync,
} from "@polaris/client/continuity";
import {
  type Attachment,
  type ApprovalDecision,
  Command,
  type CommandId,
  type RiskFinding,
  type SessionId,
  type Workspace,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect, Exit, Fiber, Predicate, Result, Stream } from "effect";
import {
  composerMode,
  type FollowUp,
  followUpCommand,
  sendQueues,
  submitCommand,
} from "./composer.ts";
import { applySessionItem, type SessionFold, summaryHead, withOlder } from "./fold.ts";
import { type OutgoingSteer, outgoingSteer, settleSteers } from "./outbox.ts";
import { requestKey, type RequestTarget } from "./requests.ts";
import { newestEndedOnScreen } from "./rows.ts";
import { Handoff } from "./handoff.ts";
import { openOutbox, type OutgoingSend } from "./sends.ts";
import { secretValue } from "./secret.ts";
import { newCommandId, ThreadFailure, type ThreadSource } from "./source.ts";
import type { TurnDetail } from "@polaris/protocol";
import { type AsideController, askFromComposer, openAsides } from "../aside/controller.ts";
import { asideView } from "../aside/model.ts";
import { approvalCommand } from "../home/model/respond.ts";

export interface ThreadState {
  readonly fold: SessionFold | null;
  /** The connection epoch the fold has caught up on; behind the live one it may be stale. */
  readonly syncedEpoch: number | null;
  /** Why the session's feed ended, as the user reads it. */
  readonly failure: string | null;
  readonly findings: ReadonlyArray<RiskFinding>;
  readonly text: string;
  /** The Turn whose Suggested Reply was used or typed over; it stays gone for that Turn. */
  readonly replyGone: string | null;
  /** Null while the Host's continuity isn't live: nothing is claimed saved. */
  readonly draftStatus: DraftStatus | null;
  /** Follow-ups waiting for the Turn in flight, oldest first. */
  readonly queued: ReadonlyArray<FollowUp>;
  /** Steers sent into the Turn in flight that the thread doesn't show yet, oldest first. */
  readonly steers: ReadonlyArray<OutgoingSteer>;
  /** Turns sent from the composer that the thread doesn't show yet, oldest first. */
  readonly sends: ReadonlyArray<OutgoingSend>;
  /** Why the last queued follow-up, answer or stop failed. */
  readonly error: string | null;
  /** Pending requests whose answer is on its way to the Host. */
  readonly answering: ReadonlyArray<string>;
  /** Why the last answer to a pending request failed, by owned request key. */
  readonly requestErrors: ReadonlyMap<string, string>;
  /** Older Turns than the thread holds: there may be more, they're on their way, or that's all. */
  readonly older: "more" | "loading" | "all";
}

export interface ThreadController {
  readonly get: () => ThreadState;
  /** The Host can steer a Turn in flight. */
  readonly canSteer: boolean;
  /** The session's Aside calls (`/btw`); the Asides themselves are in the fold. */
  readonly asides: AsideController;
  /** A Workspace's name and path; null when unknown or it couldn't be read. */
  readonly workspace: (workspaceId: WorkspaceId) => Promise<Workspace | null>;
  readonly subscribe: (listener: () => void) => () => void;
  readonly type: (text: string) => void;
  /**
   * Sends or holds the draft with `attachments`; true when it was taken, so the chips can go.
   * `harnessSteersAttachments`: the session's Harness takes files in a steer (`HarnessModels`).
   */
  readonly submit: (
    attachments?: ReadonlyArray<Attachment>,
    harnessSteersAttachments?: boolean
  ) => Promise<boolean>;
  readonly queue: (attachments?: ReadonlyArray<Attachment>) => boolean;
  /** Takes a steer that didn't land back into the composer, to send again; returns its files. */
  readonly editSteer: (id: string) => ReadonlyArray<Attachment>;
  /** Sends a failed Turn again; a retry of one whose answer was lost reuses its command id. */
  readonly sendAgain: (id: string) => void;
  /** Shows what New session left this thread: a prompt whose answer was lost, or why one was refused. */
  readonly receive: (handoff: Handoff) => void;
  readonly interrupt: () => Promise<void>;
  /** Answers a pending request; a second tap while the first is on its way does nothing. */
  readonly respond: (request: RequestTarget, decision: ApprovalDecision) => Promise<void>;
  /** Sends a Secret Request's value by `secret.provide`, trimmed; the value is never kept. */
  readonly provideSecret: (request: RequestTarget, typed: string) => Promise<void>;
  /** Queued follow-ups or a command still on its way: the thread outlives its screen. */
  readonly busy: () => boolean;
  /** The Host's connection came back: drafts that failed to save are written again. */
  readonly reconnected: () => void;
  /** Whether the Host is connected now: a Turn sent while it isn't shows as queued. */
  readonly hostLive: (live: boolean) => void;
  /** Pages in Turns older than the thread holds; does nothing while a page is on its way. */
  readonly loadOlder: () => void;
  /** The Turns with rows on screen while the app is in front. */
  readonly seen: (turnIds: ReadonlyArray<string>) => void;
  readonly dispose: () => void;
}

const initial: ThreadState = {
  fold: null,
  syncedEpoch: null,
  failure: null,
  findings: [],
  text: "",
  replyGone: null,
  draftStatus: null,
  queued: [],
  steers: [],
  sends: [],
  error: null,
  answering: [],
  requestErrors: new Map(),
  older: "more",
};

/** How many older Turns one scroll to the top brings in. */
export const OLDER_PAGE = 30;

const lastTurnOf = (fold: SessionFold | null) => fold?.turns.at(-1)?.turn ?? null;

/** A queued follow-up may go once nothing is in flight and nothing waits on the user. */
const readyForFollowUp = (fold: SessionFold) =>
  lastTurnOf(fold)?.status !== "working" &&
  fold.session.state !== "working" &&
  fold.session.state !== "starting" &&
  fold.pendingApprovals.length === 0;

export interface ThreadControllerOptions {
  /** The pause after typing before the draft is written; DraftSync's default otherwise. */
  readonly draftDelayMs?: number;
  /** The Host's name, for a failed send's line. */
  readonly hostName?: string;
}

/** A Turn whose answer was lost with the connection: the Host may have it, so only the user resends. */
export const droppedSend = (hostName = "the host") =>
  `Couldn't send: lost the connection to ${hostName}. Send again once it's back.`;

/** `/btw` while the Aside still answers: the question stays in the composer. */
export const ASIDE_BUSY = "The aside is still answering: stop it or wait, then ask again";

/** Stop while the Host is away: nothing is held to stop a later Turn once it is back. */
export const cantStop = (hostName = "the host") =>
  `Couldn't stop: lost the connection to ${hostName}. Stop again once it's back.`;

/** A steer, interrupt or follow-up whose answer was lost: never the transport's own words. */
export const lostAnswer = (hostName = "the host") => `Lost the connection to ${hostName}`;

export const openThread = (
  source: ThreadSource,
  sessionId: SessionId,
  options: ThreadControllerOptions = {}
): ThreadController => {
  let state = initial;
  let continuity: ContinuityState | null = null;
  let readRequested = -1;
  /** The Turn count the last follow-up went at, and the last send: each clears only its own. */
  let followUpTurns: number | null = null;
  let sendTurns: number | null = null;
  let findingsKey: string | null = null;
  /** A follow-up taken off the queue until it succeeds or is back on it. */
  let followingUp = false;
  /** Bumped by every edit, so an acknowledgement clears only the text it sent. */
  let generation = 0;
  let findingsFiber: Fiber.Fiber<void, ThreadFailure> | null = null;
  /** Older Turns paged in so far, oldest first; a fresh Snapshot keeps them. */
  let pages: ReadonlyArray<TurnDetail> = [];
  let away = false;
  const outbox = openOutbox();
  const listeners = new Set<() => void>();
  const fibers: Array<Fiber.Fiber<void, ThreadFailure>> = [];

  const set = (patch: Partial<ThreadState>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };

  const run = <A>(effect: Effect.Effect<A, ThreadFailure>) => Effect.runPromise(effect);
  const inFlight = new Map<string, Promise<ThreadFailure | null>>();
  /** Per action, the command whose outcome is unknown and the id a retry of it reuses. */
  const retained = new Map<string, { readonly command: string; readonly id: CommandId }>();
  /** A follow-up whose answer was lost, and the id it went under. */
  const heldFollowUps = new WeakMap<FollowUp, CommandId>();

  /**
   * Sends one command per action (`slot`) at a time; answers how it failed, or
   * null. A retry after a dropped connection reuses the command's id, or goes under `given`.
   */
  const dispatch = (
    slot: string,
    command: Command,
    given?: CommandId
  ): Promise<ThreadFailure | null> => {
    const held = inFlight.get(slot);

    if (held !== undefined) return held;
    const key = JSON.stringify(command);
    const kept = retained.get(slot);
    const id = given ?? (kept?.command === key ? kept.id : newCommandId());
    const call = source.dispatch(command, id);

    if (call === null) {
      const message = Predicate.isTagged(command, "Interrupt")
        ? cantStop(options.hostName)
        : lostAnswer(options.hostName);

      return Promise.resolve(new ThreadFailure({ message }));
    }

    if (given === undefined) retained.set(slot, { command: key, id });

    const sent = Effect.runPromise(
      call.pipe(
        Effect.match({
          onFailure: (error) => {
            // A refused retry says nothing of the try whose answer was lost: its id stays.
            if (error.ambiguous !== true && kept?.id !== id) retained.delete(slot);

            return error;
          },
          onSuccess: () => {
            retained.delete(slot);

            return null;
          },
        })
      )
    )
      // Interrupted (the thread or its Host closing): whether the Host has it is unknown.
      .catch(() => new ThreadFailure({ message: "interrupted", ambiguous: true }))
      .finally(() => {
        inFlight.delete(slot);
        listeners.forEach((listener) => listener());
      });

    inFlight.set(slot, sent);

    return sent;
  };

  /** Why a dispatch failed, as the user reads it. */
  const answerOf = (error: ThreadFailure) =>
    error.ambiguous === true ? lostAnswer(options.hostName) : error.message;

  /** `dispatch`, answering why it failed as the user reads it. */
  const send = (slot: string, command: Command): Promise<string | null> =>
    dispatch(slot, command).then((error) => (error === null ? null : answerOf(error)));

  /** Any text in the field, typed here or adopted, dismisses the reply offered then. */
  const replyGoneWith = (text: string) =>
    text === "" ? state.replyGone : (state.fold?.session.suggestedReply?.turnId ?? state.replyGone);

  const drafts: DraftSync = makeDraftSync({
    delayMs: options.draftDelayMs ?? DRAFT_SAVE_DELAY_MS,
    save: (id, text) => run(source.saveDraft(id, text)).catch(() => null),
    adopt: (id, text) => {
      if (id !== sessionId) return;
      generation++;
      set({ text, replyGone: replyGoneWith(text) });
    },
    status: (id, status) => {
      if (id === sessionId) set({ draftStatus: status });
    },
  });

  const follow = <A>(stream: Stream.Stream<A, ThreadFailure>, each: (item: A) => void) =>
    Effect.runFork(Stream.runForEach(stream, (item) => Effect.sync(() => each(item))));

  const followFindings = (fold: SessionFold) => {
    const head = summaryHead(fold);
    const ended = fold.turns.filter((entry) => entry.turn.status !== "working").length;
    const key = `${head ?? ""}:${ended}`;

    if (key === findingsKey) return;
    findingsKey = key;

    if (findingsFiber !== null) Effect.runFork(Fiber.interrupt(findingsFiber));
    findingsFiber = follow(
      source.findings({ sessionId, workspaceId: fold.session.workspaceId, head }),
      (findings) => set({ findings })
    );
  };

  const sendFollowUp = (fold: SessionFold) => {
    const next = state.queued[0];

    // One follow-up at a time: a second would share the slot and resolve with the first's answer.
    if (next === undefined || followingUp || !readyForFollowUp(fold)) return;

    if (fold.session.turnCount <= Math.max(followUpTurns ?? -1, sendTurns ?? -1)) return;
    followUpTurns = fold.session.turnCount;
    followingUp = true;
    set({ queued: state.queued.slice(1) });
    const id = heldFollowUps.get(next) ?? newCommandId();

    void dispatch("follow-up", followUpCommand(sessionId, next), id).then((failure) => {
      followingUp = false;

      // The Host may hold it: every later try goes under this id, whatever else goes meanwhile.
      if (failure?.ambiguous === true) heldFollowUps.set(next, id);
      const error = failure === null ? null : answerOf(failure);

      if (error === null) {
        set({});

        return state.fold === null ? undefined : sendFollowUp(state.fold);
      }

      followUpTurns = null;
      // One publication: the registry never sees this follow-up neither queued nor sending.
      set({ queued: [next, ...state.queued], error });
    });
  };

  fibers.push(
    follow(source.session(sessionId), (item) => {
      const applied = applySessionItem(state.fold, item);

      const fold =
        applied !== null && Predicate.isTagged(item, "Snapshot")
          ? withOlder(applied, pages)
          : applied;

      if (fold === state.fold || fold === null) return;
      outbox.turns(
        fold.session.turnCount,
        fold.turns.map((entry) => entry.turn)
      );
      const syncedEpoch = fold.synchronized ? source.syncedEpoch() : null;
      set({
        fold,
        syncedEpoch,
        steers: settleSteers(state.steers, fold.turns),
        sends: outbox.view(),
      });
      followFindings(fold);
      sendFollowUp(fold);
    })
  );

  fibers.push(
    follow(source.continuity, (item) => {
      continuity = applyContinuity(continuity ?? emptyContinuity, item);
      const held = continuity.drafts.get(sessionId);

      if (held !== undefined) drafts.receive(held);
    })
  );

  fibers[0]?.addObserver((exit) => {
    if (Exit.isFailure(exit)) set({ failure: "This session's feed stopped" });
  });

  const type = (text: string) => {
    generation++;
    set({ text, replyGone: replyGoneWith(text), error: null });

    if (continuity !== null) drafts.edit(sessionId, text);
  };

  const clearSent = () => {
    type("");
    void drafts.flush(sessionId);
  };

  const asides = openAsides(source.asides, sessionId);

  /** `/btw` asks in the Aside from every send path; nothing is queued, sent or steered. */
  const askedAside = () => {
    const answering = asideView(state.fold?.asides ?? []).answering !== null;
    const asked = askFromComposer({ text: () => state.text, type }, asides, answering);

    if (asked === "busy") set({ error: ASIDE_BUSY });

    return asked !== "not-aside";
  };

  const queue = (attachments: ReadonlyArray<Attachment> = []) => {
    const text = state.text.trim();

    if (text === "" || askedAside()) return false;
    set({ queued: [...state.queued, { text, attachments }] });
    clearSent();

    return true;
  };

  /** Shows the steer in the thread at once; it stays there until it lands or fails. */
  const steer = async (
    fold: SessionFold,
    command: Command,
    attachments: ReadonlyArray<Attachment>
  ) => {
    const turnId = lastTurnOf(fold)?.id;

    if (turnId === undefined) return false;
    const entry = outgoingSteer(fold.turns, turnId, state.text, attachments);
    set({ steers: [...state.steers, entry] });
    clearSent();
    const error = await send(`steer:${entry.id}`, command);

    const steers = state.steers.map((held): OutgoingSteer =>
      held.id === entry.id ? { ...held, status: error === null ? "sent" : "failed", error } : held
    );

    set({ steers: settleSteers(steers, state.fold?.turns ?? []) });

    return true;
  };

  /** Dispatches once the Host is live (the source waits for it); one slot per send, for its id. */
  const dispatchSend = async (entry: Pick<OutgoingSend, "id" | "command">) => {
    // A follow-up queued meanwhile waits for this Turn, not the one before it.
    sendTurns = outbox.baselineOf(entry.id);
    const failure = await dispatch(`send:${entry.id}`, entry.command, outbox.commandIdOf(entry.id));

    if (failure !== null) sendTurns = null;

    outbox.step(
      entry.id,
      failure === null
        ? { type: "answered" }
        : failure.ambiguous === true
          ? { type: "lost", error: droppedSend(options.hostName) }
          : { type: "refused", error: failure.message }
    );
    set({ sends: outbox.view() });

    // Its Turn may have ended before the answer: no feed event is left to send the follow-up.
    if (failure === null && state.fold !== null) sendFollowUp(state.fold);
  };

  const sendAgain = (id: string) => {
    const held = state.sends.find((entry) => entry.id === id);
    const turnCount = state.fold?.session.turnCount;

    if (held?.status !== "failed" || turnCount === undefined || outbox.pending()) return;

    // Last in the outbox: it goes after anything that went meanwhile.
    const again = outbox.again(id, away);

    if (again === null) return;
    set({ sends: outbox.view() });
    void dispatchSend(again);
  };

  const receive = Handoff.$match({
    LostSend: ({ commandId, text, attachments, command }) => {
      outbox.addLost(
        { text, attachments, command },
        { commandId, error: droppedSend(options.hostName) }
      );
      set({ sends: outbox.view() });
    },
    Notice: ({ text }) => set({ error: text }),
  });

  const editSteer = (id: string) => {
    const held = state.steers.find((entry) => entry.id === id);

    if (held === undefined || held.status !== "failed") return [];
    set({ steers: state.steers.filter((entry) => entry !== held) });
    type(state.text.trim() === "" ? held.text : `${state.text.trimEnd()}\n${held.text}`);

    return held.attachments;
  };

  const submit = async (
    attachments: ReadonlyArray<Attachment> = [],
    harnessSteersAttachments = false
  ) => {
    const ids = attachments.map((attachment) => attachment.id);
    const steersAttachments = harnessSteersAttachments && source.canSteerAttachments === true;
    const fold = state.fold;

    if (fold === null || askedAside()) return false;

    const mode = composerMode({
      state: fold.session.state,
      lastTurn: lastTurnOf(fold)?.status ?? null,
      pendingApprovals: fold.pendingApprovals,
      canSteer: source.canSteer,
    });

    // A Turn still on its way: the next message waits for it, as a follow-up.
    if (sendQueues(mode, ids, steersAttachments) || (mode.kind === "send" && outbox.pending()))
      return queue(attachments);
    const command = submitCommand(mode, sessionId, state.text, ids, steersAttachments);

    // A Send already on its way carries its own attachments, not chips added since.
    if (command === null || inFlight.has("composer")) return false;

    if (mode.kind === "steer") return steer(fold, command, attachments);

    if (mode.kind === "send") {
      const entry = outbox.add({ text: state.text, attachments, command }, away);

      set({ sends: outbox.view() });
      clearSent();
      void dispatchSend(entry);

      return true;
    }

    const sentAt = generation;
    const error = await send("composer", command);

    if (error !== null) set({ error });
    else if (generation === sentAt) clearSent();

    return error === null;
  };

  const interrupt = async () => {
    // Names the Turn on screen: after a reconnect it may no longer be the one in flight.
    const shown = lastTurnOf(state.fold);
    const turnId = shown?.status === "working" ? { turnId: shown.id } : {};
    const error = await send("interrupt", Command.cases.Interrupt.make({ sessionId, ...turnId }));

    if (error !== null) set({ error });
  };

  /** Marks the request answering until `sending` settles, then records why it failed, if it did. */
  const answering = async (key: string, sending: Promise<string | null>) => {
    const errors = new Map(state.requestErrors);
    errors.delete(key);
    set({ answering: [...state.answering, key], requestErrors: errors });
    const error = await sending;
    const after = new Map(state.requestErrors);

    if (error !== null) after.set(key, error);
    set({ answering: state.answering.filter((held) => held !== key), requestErrors: after });
  };

  const respond = async (request: RequestTarget, decision: ApprovalDecision) => {
    const key = requestKey(request);
    const slot = `request:${key}`;
    const held = inFlight.get(slot);

    if (held !== undefined) return void (await held);

    // A secret on its way answers this request too: one answer per request at a time.
    if (state.answering.includes(key)) return;
    await answering(key, send(slot, approvalCommand(request, decision)));
  };

  const provideSecret = async (request: RequestTarget, typed: string) => {
    const key = requestKey(request);

    if (state.answering.includes(key)) return;
    const value = secretValue(typed);

    if (Result.isFailure(value))
      return set({ requestErrors: new Map(state.requestErrors).set(key, value.failure) });

    const sending = Effect.runPromise(
      source.provideSecret(request.sessionId, request.id, value.success).pipe(
        Effect.match({
          onSuccess: () => null,
          onFailure: (error) =>
            error.ambiguous === true ? lostAnswer(options.hostName) : error.message,
        })
      )
    ).catch(() => lostAnswer(options.hostName));

    await answering(key, sending);
  };

  const loadOlder = () => {
    const first = state.fold?.turns[0]?.turn.index ?? 0;

    if (state.older !== "more" || state.fold === null) return;

    if (first === 0) return set({ older: "all" });
    set({ older: "loading" });

    const paged = source.olderTurns(sessionId, first, OLDER_PAGE).pipe(
      Effect.match({
        // A dropped connection tries again on the next scroll; a refusal is the end.
        onFailure: (error) => set({ older: error.ambiguous === true ? "more" : "all" }),
        onSuccess: (page) => {
          if (page === null) return set({ older: "all" });
          pages = [...page.turns, ...pages];

          set({
            fold: state.fold === null ? null : withOlder(state.fold, page.turns),
            older: page.hasMore ? "more" : "all",
          });
        },
      })
    );

    void Effect.runPromise(paged);
  };

  const seen = (turnIds: ReadonlyArray<string>) => {
    const fold = state.fold;

    if (fold === null || continuity === null) return;
    const newest = newestEndedOnScreen(fold.turns, turnIds);
    const held = continuity.reads.get(sessionId)?.turnIndex ?? -1;

    if (newest === null || newest.turn.index <= Math.max(held, readRequested)) return;
    readRequested = newest.turn.index;
    void run(source.markRead(sessionId, newest.turn.id)).catch(() => {
      readRequested = -1;
    });
  };

  return {
    get: () => state,
    canSteer: source.canSteer,
    asides,
    workspace: (workspaceId) => run(source.workspace(workspaceId)).catch(() => null),
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    type,
    submit,
    queue,
    editSteer,
    sendAgain,
    receive,
    interrupt,
    respond,
    provideSecret,
    busy: () =>
      followingUp ||
      state.queued.length > 0 ||
      inFlight.size > 0 ||
      state.steers.some((entry) => entry.status !== "failed") ||
      outbox.pending(),
    seen,
    loadOlder,
    reconnected: () => void drafts.retry(),
    hostLive: (live) => {
      away = !live;

      if (outbox.connection(live)) set({ sends: outbox.view() });
    },
    dispose: () => {
      void drafts.flush(sessionId).finally(() => drafts.dispose());
      [...fibers, ...(findingsFiber === null ? [] : [findingsFiber])].forEach((fiber) =>
        Effect.runFork(Fiber.interrupt(fiber))
      );
      listeners.clear();
    },
  };
};
