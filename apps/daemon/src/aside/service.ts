/**
 * The Aside service (ADR 0125): `aside.ask`, `aside.stop` and `aside.clear`. Each question is
 * answered by a one-shot runner over the session's transcript and recorded as Aside events;
 * nothing here reaches the session's Harness, and a Turn starting or ending cancels nothing.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Aside,
  AsideAnswerer,
  type AsideEntry,
  AsideEntryId,
  AsideId,
  AsideRefused,
  DomainEvent,
  NotFound,
  openAside,
  type SessionId,
  type SuggestedReplySettings,
} from "@polaris/protocol";
import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  Fiber,
  FiberMap,
  Layer,
  Option,
  Predicate,
  type Scope,
  Semaphore,
} from "effect";
import { SuggestedReplyPreference } from "../engine/suggestedReplyPreference.ts";
import { Availability } from "../harness/availability/Availability.ts";
import { HarnessError } from "../harness/HarnessDriver.ts";
import { asidesOf } from "../store/asides.ts";
import { EventStore } from "../store/EventStore.ts";
import { LiveItem } from "../store/hub.ts";
import type { ReadModel, SessionRecord } from "../store/model.ts";
import type { RunnableFallback } from "../suggestedReply/rules.ts";
import { AsideAnswering } from "./answering.ts";
import { asideHistory, asideMark, type AsideMark } from "./history.ts";
import { withInFlight } from "./inFlight.ts";
import { asidePrompt, instructions } from "./prompt.ts";
import { fallbackAnswerer, ownAnswerer } from "./rules.ts";
import type { AsideRunner } from "./runner.ts";
import { silenceDeadline } from "./silence.ts";

/** An answer that takes longer fails; the question stays, and the user can ask again. */
export const ASIDE_TIMEOUT = Duration.minutes(2);

/** The session's latest Turns an Aside's history is built from; older ones are left out. */
export const ASIDE_TURNS = 64;

/** Product copy: why an answer failed, as Clients show it. */
export const RESTARTED = "The Host restarted before the answer finished. Ask again.";

export const TIMED_OUT = "The answer took too long and was stopped. Ask again.";

/** A Harness that sends nothing at all for this long is stuck: the answer fails without the wait. */
export const ASIDE_SILENCE = Duration.seconds(30);

export const WENT_SILENT = "The Harness stopped responding, so the answer was stopped. Ask again.";

export interface AsidesOptions {
  /** Default: the real runners, or the scripted one under `POLARIS_BENCH_HARNESS=1`. */
  readonly runner?: AsideRunner;
  readonly timeout?: Duration.Input;
  readonly silence?: Duration.Input;
}

/** What the service reads besides the log: the Host's Suggested Reply preference, for the fallback. */
export interface AsideSeams {
  readonly settings: Effect.Effect<SuggestedReplySettings>;
}

/** Loaded on the first question: the real runners, or the scripted one under `POLARIS_BENCH_HARNESS=1`. */
const defaultRunner = () =>
  Effect.promise(async () =>
    process.env.POLARIS_BENCH_HARNESS === "1"
      ? (await import("./bench.ts")).benchAside
      : (await import("./live.ts")).liveAside
  );

const refused = (reason: AsideRefused["reason"], message: string) =>
  new AsideRefused({ reason, message });

const notFound = (sessionId: SessionId) => new NotFound({ what: "session", id: sessionId });

/** A fresh directory only this user can write, removed when the answer's scope closes. */
const scratch = Effect.acquireRelease(
  Effect.tryPromise({
    try: () => mkdtemp(join(tmpdir(), "polaris-aside-")),
    catch: (cause) =>
      new HarnessError({
        harness: "polaris",
        message: "Could not make a scratch directory",
        cause,
      }),
  }),
  (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true }))
);

const answeringEntry = (aside: Aside | undefined): AsideEntry | undefined =>
  aside?.entries.find((entry) => entry.status === "answering");

/** Whether `entryId` of the session is still being answered, with the Aside it belongs to. */
const stillAnswering = (model: ReadModel, sessionId: SessionId, entryId: AsideEntryId) => {
  const record = model.sessions.get(sessionId);

  return record === undefined
    ? undefined
    : asidesOf(record).find((aside) =>
        aside.entries.some((entry) => entry.id === entryId && entry.status === "answering")
      );
};

/** How an answer ended; a failed or stopped one keeps the text written up to its ending. */
type Ending =
  | { readonly kind: "answered"; readonly answer: string }
  | { readonly kind: "failed"; readonly error: string }
  | { readonly kind: "stopped" };

const endingEvent = (
  ids: { readonly sessionId: SessionId; readonly asideId: AsideId; readonly entryId: AsideEntryId },
  ending: Ending,
  written: string,
  endedAt: string
): DomainEvent => {
  const fields = { ...ids, answer: ending.kind === "answered" ? ending.answer : written, endedAt };

  if (ending.kind === "answered") return DomainEvent.cases.AsideAnswered.make(fields);

  if (ending.kind === "stopped") return DomainEvent.cases.AsideStopped.make(fields);

  return DomainEvent.cases.AsideFailed.make({ ...fields, error: ending.error });
};

/** Every entry the model still has `answering`: after a restart, none has a runner. */
const orphans = (model: ReadModel, endedAt: string): ReadonlyArray<DomainEvent> =>
  [...model.sessions.values()].flatMap((record: SessionRecord) =>
    asidesOf(record).flatMap((aside) =>
      aside.entries
        .filter((entry) => entry.status === "answering")
        .map((entry) =>
          DomainEvent.cases.AsideFailed.make({
            sessionId: record.session.id,
            asideId: aside.id,
            entryId: entry.id,
            answer: entry.answer,
            error: RESTARTED,
            endedAt,
          })
        )
    )
  );

const make = (options: AsidesOptions & AsideSeams) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const availability = yield* Availability;
    const answering = yield* AsideAnswering;
    /** Each answer's fiber, kept until its runner is reaped (after its ending event, on a Stop). */
    const running = yield* FiberMap.make<AsideEntryId>();
    const timeout = options.timeout ?? ASIDE_TIMEOUT;
    const silence = options.silence ?? ASIDE_SILENCE;
    const now = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString());
    /** Where the session stood at each open Aside's last question (lost on a restart). */
    const marks = new Map<AsideId, AsideMark | null>();
    let runner: AsideRunner | undefined = options.runner;
    /** One per session with an Aside: its ask, Stop and Clear take turns. */
    const locks = new Map<SessionId, Semaphore.Semaphore>();

    const serial = <A, E>(sessionId: SessionId, effect: Effect.Effect<A, E>) => {
      const lock = locks.get(sessionId) ?? Semaphore.makeUnsafe(1);

      locks.set(sessionId, lock);

      return Semaphore.withPermit(lock, effect);
    };

    const record = (events: (model: ReadModel) => ReadonlyArray<DomainEvent>) =>
      store
        .commit({ commandId: null, decide: (model) => Effect.succeed(events(model)) })
        .pipe(Effect.orDie);

    /**
     * Records the ending unless the entry already ended: the first of answer and Stop wins. The
     * text is sealed first, so a delta lands in the answer or is dropped; `decide` only reads it.
     */
    const end = (sessionId: SessionId, entryId: AsideEntryId, ending: Ending) =>
      // Sealed means committed: a cancelled Stop would drop text from an answer that goes on, and
      // a commit cancelled mid-batch is still written, so undoing the seal can't be told apart.
      Effect.uninterruptible(
        Effect.gen(function* () {
          const endedAt = yield* now;
          const written = answering.seal(sessionId, entryId);

          // A failed batch decides each command again (EventStore's writeBatch), so this stays pure.
          yield* record((model) => {
            const aside = stillAnswering(model, sessionId, entryId);

            return aside === undefined
              ? []
              : [endingEvent({ sessionId, asideId: aside.id, entryId }, ending, written, endedAt)];
          });
          answering.end(sessionId, entryId);
        })
      );

    /** The Harness that answers this session's Asides now, or null. */
    const answererOf = (session: SessionRecord["session"]) =>
      Effect.gen(function* () {
        // The session's own Harness needs no report; a fallback must be ready now.
        return (
          ownAnswerer(session) ??
          fallbackAnswerer(yield* options.settings, yield* availability.get("when-stale"))
        );
      });

    /** The prompt for `entryId`: the session as it stands now, then the Aside before it. */
    const promptFor = (sessionId: SessionId, asideId: AsideId, entryId: AsideEntryId) =>
      Effect.gen(function* () {
        const model = yield* store.model;
        const session = model.sessions.get(sessionId);
        const aside = session && asidesOf(session).find((a) => a.id === asideId);
        const entry = aside?.entries.find((e) => e.id === entryId);

        if (aside === undefined || entry === undefined)
          return yield* new HarnessError({ harness: "polaris", message: "The session is gone" });

        const turns = yield* store
          .readTurns({ sessionId, beforeIndex: null, limit: ASIDE_TURNS })
          .pipe(Effect.orDie);

        const items = yield* store
          .readTurnItems({ turnIds: turns.map((turn) => turn.id), upTo: model.sequence })
          .pipe(Effect.orDie);

        const since = marks.get(asideId) ?? null;

        marks.set(asideId, asideMark(turns, items));

        // What the Turn in flight is writing now; the mark above counts committed items only.
        const live = withInFlight(turns, items, yield* store.inFlight(sessionId));

        return asidePrompt(
          asideHistory({ turns, items: live, since }),
          aside.entries.filter((e) => e.id !== entryId),
          entry.question
        );
      });

    const answer = (
      sessionId: SessionId,
      asideId: AsideId,
      entryId: AsideEntryId,
      by: RunnableFallback,
      alive: Effect.Effect<void>
    ): Effect.Effect<string, HarnessError, Scope.Scope> =>
      Effect.gen(function* () {
        const prompt = yield* promptFor(sessionId, asideId, entryId);

        runner ??= yield* defaultRunner();
        const dir = yield* scratch;

        return yield* runner(
          by.harness,
          { instructions, prompt, model: by.model, effort: by.effort, daybreak: by.daybreak },
          dir,
          (text) =>
            Effect.suspend(() => {
              const offset = answering.append(sessionId, entryId, text);

              // Text written after the entry ended (a Stop racing the runner) is dropped.
              return offset === null
                ? Effect.void
                : store
                    .publishEphemeral(
                      LiveItem.AsideDelta({ sessionId, asideId, entryId, text, offset })
                    )
                    .pipe(Effect.andThen(alive));
            }),
          alive
        );
      });

    const failed = (sessionId: SessionId, entryId: AsideEntryId, error: string) =>
      end(sessionId, entryId, { kind: "failed", error });

    /** How the runner's own fiber ended, recorded; an interrupt is Stop's, which recorded its own. */
    const settle = (sessionId: SessionId, entryId: AsideEntryId) =>
      Effect.matchCauseEffect({
        onSuccess: (text: string) => end(sessionId, entryId, { kind: "answered", answer: text }),
        onFailure: (cause: Cause.Cause<HarnessError>) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logWarning("aside failed", cause).pipe(
                Effect.andThen(
                  failed(
                    sessionId,
                    entryId,
                    Option.match(Cause.findErrorOption(cause), {
                      onNone: () => "The answer failed unexpectedly. Ask again.",
                      onSome: (error) => error.message,
                    })
                  )
                )
              ),
      });

    /**
     * One answer from start to its ending event. The runner has its own fiber, so a timeout
     * records the failure at once and only then waits for the process to be ended and reaped.
     */
    const run = (
      sessionId: SessionId,
      asideId: AsideId,
      entryId: AsideEntryId,
      by: RunnableFallback
    ) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const quiet = yield* silenceDeadline(silence);

          const job = yield* Effect.forkDetach(
            Effect.interruptible(
              Effect.scoped(answer(sessionId, asideId, entryId, by, quiet.alive))
            )
          );

          /** Recorded first; only then is the runner ended and reaped, behind the event. */
          const cut = (error: string) =>
            failed(sessionId, entryId, error).pipe(
              Effect.andThen(Effect.logWarning(`aside on ${by.harness} cut short: ${error}`)),
              Effect.andThen(Fiber.interrupt(job)),
              Effect.andThen(Effect.interrupt)
            );

          return yield* restore(
            Effect.raceFirst(
              Fiber.join(job).pipe(Effect.timeoutOption(timeout)),
              Effect.as(quiet.expired, WENT_SILENT)
            )
          ).pipe(
            Effect.flatMap((ended) =>
              Predicate.isString(ended)
                ? cut(ended)
                : Option.match(ended, {
                    onSome: (text) => Effect.succeed(text),
                    onNone: () => cut(TIMED_OUT),
                  })
            ),
            settle(sessionId, entryId),
            // However this ends (Stop interrupts it), the runner's process group is ended and reaped.
            Effect.ensuring(Fiber.interrupt(job))
          );
        })
      );

    const ask = Effect.fn("aside.ask")(function* (sessionId: SessionId, question: string) {
      const session = (yield* store.model).sessions.get(sessionId);

      if (session === undefined) return yield* notFound(sessionId);

      if (session.session.turnCount === 0)
        return yield* refused("no-transcript", "This session has no Turn to answer from yet.");
      const by = yield* answererOf(session.session);

      if (by === null)
        return yield* refused(
          "no-runner",
          "Asides need Claude Code or Codex ready on this Host to answer."
        );
      const entryId = AsideEntryId.make(crypto.randomUUID());
      const fresh = AsideId.make(crypto.randomUUID());
      const askedAt = yield* now;

      // A cancelled RPC can't leave a committed question without its runner, nor Stop slip between.
      const asideId = yield* serial(
        sessionId,
        Effect.uninterruptible(
          Effect.gen(function* () {
            let opened: AsideId | null = null;

            // Under the commit lock: one open Aside, and one answer at a time in it.
            yield* record((model) => {
              const latest = model.sessions.get(sessionId);

              // A retried batch decides again: only the last decision counts.
              opened = null;

              if (latest === undefined) return [];
              const open = openAside(asidesOf(latest));

              if (answeringEntry(open) !== undefined) return [];
              opened = open?.id ?? fresh;

              return [
                DomainEvent.cases.AsideAsked.make({
                  sessionId,
                  asideId: opened,
                  entryId,
                  question,
                  answeredBy: AsideAnswerer.make({ harness: by.harness, model: by.model }),
                  askedAt,
                }),
              ];
            });

            if (opened === null) return null;
            answering.start(sessionId, opened, entryId);
            yield* FiberMap.run(
              running,
              entryId,
              Effect.interruptible(run(sessionId, opened, entryId, by))
            );

            return opened;
          })
        )
      );

      if (asideId === null)
        return yield* refused("answering", "The last question is still being answered.");

      return { asideId, entryId };
    });

    /**
     * Ends `entryId`'s answer as stopped, keeping what it wrote; nothing once it has ended. The
     * event is recorded first, and the runner is ended and reaped behind it.
     */
    const stopEntry = (sessionId: SessionId, entryId: AsideEntryId) =>
      // A cancelled Stop whose ending is recorded still ends its runner.
      Effect.uninterruptible(
        Effect.gen(function* () {
          const current = answering.current(sessionId);
          const mine = current?.entryId === entryId;

          yield* end(sessionId, entryId, { kind: "stopped" });

          if (!mine) return;
          const fiber = Option.getOrUndefined(FiberMap.getUnsafe(running, entryId));

          // Interrupted without waiting; it stays in the map until its runner is reaped.
          fiber?.interruptUnsafe();
        })
      );

    const stop = Effect.fn("aside.stop")(function* (sessionId: SessionId, entryId: AsideEntryId) {
      if (!(yield* store.model).sessions.has(sessionId)) return yield* notFound(sessionId);
      yield* serial(sessionId, stopEntry(sessionId, entryId));
    });

    const clearOpen = (sessionId: SessionId) =>
      Effect.gen(function* () {
        const session = (yield* store.model).sessions.get(sessionId);
        const entry = session && answeringEntry(openAside(asidesOf(session)));

        if (entry !== undefined) yield* stopEntry(sessionId, entry.id);
        const clearedAt = yield* now;
        let cleared: AsideId | null = null;

        yield* record((model) => {
          const latest = model.sessions.get(sessionId);
          const open = latest && openAside(asidesOf(latest));

          cleared = null;

          if (open === undefined || answeringEntry(open) !== undefined) return [];
          cleared = open.id;

          return [DomainEvent.cases.AsideCleared.make({ sessionId, asideId: open.id, clearedAt })];
        });

        if (cleared !== null) marks.delete(cleared);
      });

    const clear = Effect.fn("aside.clear")(function* (sessionId: SessionId) {
      if (!(yield* store.model).sessions.has(sessionId)) return yield* notFound(sessionId);
      yield* serial(sessionId, clearOpen(sessionId));
    });

    // A restart leaves no runner behind: what was being answered then has failed.
    const startedAt = yield* now;

    yield* record((model) => orphans(model, startedAt));

    return Asides.of({ ask, stop, clear, inFlight: FiberMap.size(running) });
  });

export class Asides extends Context.Service<
  Asides,
  {
    readonly ask: (
      sessionId: SessionId,
      question: string
    ) => Effect.Effect<
      { readonly asideId: AsideId; readonly entryId: AsideEntryId },
      NotFound | AsideRefused
    >;
    readonly stop: (sessionId: SessionId, entryId: AsideEntryId) => Effect.Effect<void, NotFound>;
    readonly clear: (sessionId: SessionId) => Effect.Effect<void, NotFound>;
    /** Answers being written now (for tests and diagnostics). */
    readonly inFlight: Effect.Effect<number>;
  }
>()("polaris/daemon/aside/Asides") {
  /** The Daemon's: on the Host's Suggested Reply preference. Requires `AsideAnswering`. */
  static readonly layer = (options: AsidesOptions = {}) =>
    Layer.effect(
      Asides,
      Effect.flatMap(SuggestedReplyPreference, (preference) =>
        make({ ...options, settings: preference.current })
      )
    );

  /** The same, on seams a test supplies. */
  static readonly layerWith = (options: AsidesOptions & AsideSeams) =>
    Layer.effect(Asides, make(options));
}
