/** A fake runner and a seeded session for the Aside tests: the Engine and store are real. */
import {
  type Aside,
  DomainEvent,
  type HarnessKind,
  type SessionState,
  SuggestedReplySettings,
  TurnItem,
  type Turn,
} from "@polaris/protocol";
import { Clock, Deferred, type Duration, Effect, Layer, Stream } from "effect";
import { Engine } from "../engine/Engine.ts";
import { engineLayer, type FakeDriver, fakeEngineParts } from "../engine/testing.ts";
import { Availability } from "../harness/availability/Availability.ts";
import { HarnessError } from "../harness/HarnessDriver.ts";
import { asidesOf } from "../store/asides.ts";
import { type CommitOptions, EventStore, type Rejection } from "../store/EventStore.ts";
import { agentSession, report, sessionId, turn, workspace } from "../suggestedReply/testing.ts";
import { AsideAnswering } from "./answering.ts";
import type { AsideJob, AsideRunner } from "./runner.ts";
import { ASIDE_SILENCE, ASIDE_TIMEOUT, Asides } from "./service.ts";

export interface Call {
  readonly harness: string;
  readonly job: AsideJob;
  readonly cwd: string;
  interrupted: boolean;
}

/**
 * A runner that writes `chunks`, then waits for `release` (never, unless a test calls it) and
 * answers with the chunks joined, or fails with `failWith` instead.
 */
export const scripted = (
  options: { readonly chunks?: ReadonlyArray<string>; readonly failWith?: string } = {}
) => {
  const calls: Array<Call> = [];
  const chunks = options.chunks ?? ["It is ", "parsing."];
  const gate = Effect.runSync(Deferred.make<void>());

  const runner: AsideRunner = (harness, job, cwd, progress) => {
    const call: Call = { harness, job, cwd, interrupted: false };
    calls.push(call);

    return Effect.forEach(chunks, progress, { discard: true }).pipe(
      Effect.andThen(Deferred.await(gate)),
      Effect.andThen(
        options.failWith === undefined
          ? Effect.succeed(chunks.join(""))
          : Effect.fail(new HarnessError({ harness, message: options.failWith }))
      ),
      Effect.onInterrupt(() => Effect.sync(() => (call.interrupted = true)))
    );
  };

  return { calls, runner, release: Deferred.succeed(gate, undefined) };
};

export const commitAll = (events: ReadonlyArray<DomainEvent>) =>
  Effect.flatMap(EventStore, (store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

export const started = (t: Turn) => DomainEvent.cases.TurnStarted.make({ turn: t });

export const ended = (t: Turn) => DomainEvent.cases.TurnEnded.make({ turn: t });

export const said = (t: Turn, text: string) =>
  DomainEvent.cases.TurnItemCompleted.make({
    sessionId,
    turnId: t.id,
    item: TurnItem.cases.AssistantMessage.make({ id: `m-${t.id}`, text }),
    subagentId: null,
  });

/** A session on `harness` in `state` whose one Turn ended; no Harness process was ever opened. */
export const seed = (harness: HarnessKind = "codex", state: SessionState = "idle") =>
  commitAll([
    DomainEvent.cases.WorkspaceRegistered.make({ workspace }),
    DomainEvent.cases.SessionCreated.make({ session: agentSession({ harness, state }) }),
    started(turn(0, "working", "Fix the parser")),
    said(turn(0), "Fixed the parser."),
    ended(turn(0)),
  ]);

export const asides: Effect.Effect<ReadonlyArray<Aside>, never, EventStore> = Effect.flatMap(
  EventStore,
  (store) =>
    Effect.map(store.model, (model) => {
      const record = model.sessions.get(sessionId);

      return record === undefined ? [] : asidesOf(record);
    })
);

/** Real time, also in a test that provides a TestClock. */
const liveClock = Clock.Clock.defaultValue();

/** Polls until `ok`, for what a forked answer commits after the RPC returned. */
export const eventually = <A, R>(
  read: Effect.Effect<A, never, R>,
  ok: (a: A) => boolean,
  what = "condition"
) =>
  Effect.gen(function* () {
    const deadline = Date.now() + 15_000;

    for (;;) {
      const value = yield* read;

      if (ok(value)) return value;

      if (Date.now() > deadline)
        return yield* Effect.die(new Error(`eventually timed out waiting for ${what}`));
      yield* Effect.sleep("5 millis").pipe(Effect.provideService(Clock.Clock, liveClock));
    }
  });

export const statuses = Effect.map(asides, (all) =>
  all.flatMap((aside) => aside.entries.map((entry) => entry.status))
);

export type World = Asides | Engine | EventStore | AsideAnswering;

export interface WorldOptions {
  readonly runner: AsideRunner;
  readonly filename: string;
  readonly driver?: FakeDriver;
  /** The Harnesses ready on the Host; default Codex. */
  readonly ready?: ReadonlyArray<"claude" | "codex">;
  readonly settings?: SuggestedReplySettings;
  readonly timeout?: Duration.Input;
  readonly silence?: Duration.Input;
  /** Runs right after each live subscription opens, before its stream reads anything else. */
  readonly afterSubscribe?: () => Effect.Effect<void>;
  /** Runs as each commit is called, before it is queued. */
  readonly beforeCommit?: () => void;
  /** Runs after each commit, before its caller goes on. */
  readonly afterCommit?: () => Effect.Effect<void>;
  /** When true for a commit, its `decide` runs once and is dropped first, as in a failed batch. */
  readonly failFirstBatch?: () => boolean;
}

/** A commit whose first batch failed after deciding: the store decides it again and writes that. */
const retried = <E extends Rejection>(
  store: EventStore["Service"],
  options: CommitOptions<E>,
  fails: boolean
) =>
  fails
    ? Effect.flatMap(store.model, (model) =>
        options.decide(model).pipe(Effect.ignore, Effect.andThen(store.commit(options)))
      )
    : store.commit(options);

/** The Aside service over a real Engine and store, with a fake runner and Harness driver. */
export const world = (options: WorldOptions): Layer.Layer<World> => {
  const parts = fakeEngineParts("codex");
  const hook = options.afterSubscribe;

  const engine = engineLayer({
    filename: options.filename,
    fakes: parts.fakes,
    drivers: [options.driver ?? parts.driver],
    wrapStore: (store) => ({
      ...store,
      subscribe: (o) => Effect.tap(store.subscribe(o), hook ?? (() => Effect.void)),
      commit: (o) =>
        Effect.suspend(() => {
          options.beforeCommit?.();

          return Effect.tap(
            retried(store, o, options.failFirstBatch?.() === true),
            options.afterCommit ?? (() => Effect.void)
          );
        }),
    }),
  }).pipe(Layer.provideMerge(AsideAnswering.layer));

  return Asides.layerWith({
    runner: options.runner,
    settings: Effect.succeed(options.settings ?? SuggestedReplySettings.make({ enabled: false })),
    timeout: options.timeout ?? ASIDE_TIMEOUT,
    silence: options.silence ?? ASIDE_SILENCE,
  }).pipe(
    Layer.provideMerge(engine),
    Layer.provide(
      Layer.succeed(Availability)(
        Availability.of({
          get: () => Effect.succeed(report(...(options.ready ?? ["codex"]))),
          changes: Stream.empty,
        })
      )
    )
  );
};

export const run = <A, E>(options: WorldOptions, program: Effect.Effect<A, E, World>) =>
  Effect.runPromise(program.pipe(Effect.provide(world(options))));
