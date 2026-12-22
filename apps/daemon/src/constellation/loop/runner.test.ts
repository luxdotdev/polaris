import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DomainEvent,
  ExitCondition,
  HostId,
  type Loop,
  LoopAction,
  type PermissionMode,
} from "@polaris/protocol";
import { Effect, Layer, Predicate, Stream } from "effect";
import { C, CID, HOST, LEAD, ctx, draft } from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import { EventStore } from "../../store/EventStore.ts";
import { commitJournal } from "../delivery/journal.ts";
import { session, wait } from "../delivery/testing.ts";
import { ConstellationOwner } from "../runtime.ts";
import { LoopChecks, type LoopCheckService } from "./check.ts";
import { acceptOf, claimOf, dispatchOf, F, firstRound, L, mapFix } from "./loop.testing.ts";
import { loopOf, roundBasis } from "./model.ts";
import {
  liveLoopProcessHost,
  type LoopCommandResult,
  type LoopProcessHost,
  startLoopCommand,
  startedOf,
} from "./process.ts";
import { LoopRunner, loopRunnerLayer } from "./runner.ts";
import { endOf, KILLED, lf, runUntil, shell } from "./shell.testing.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "polaris-loop-run-")));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** How often a check reached the Loop's checkout. */
let asked = 0;

/** What happens while the Loop's checkout is prepared: the wait a check can sit in. */
let preparing: Effect.Effect<void> = Effect.void;

const world = (
  owner = HOST,
  processes: LoopProcessHost = liveLoopProcessHost,
  timeoutMs = 10_000,
  start: LoopCheckService["start"] = startLoopCommand
) =>
  loopRunnerLayer.pipe(
    Layer.provide(
      Layer.succeed(LoopChecks)({
        checkout: () => Effect.suspend(() => ((asked += 1), preparing)).pipe(Effect.as(dir)),
        head: () => Effect.succeed("head"),
        count: () => Effect.succeed(null),
        timeoutMs,
        processes,
        start,
      })
    ),
    Layer.provide(Layer.succeed(ConstellationOwner)(owner)),
    Layer.provideMerge(EventStore.layerSqlite(":memory:"))
  );

/** The Lead's session in `mode`, and a command Loop whose first Round is complete. */
const seed = Effect.fnUntraced(function* (command: string, mode: PermissionMode) {
  const store = yield* EventStore;
  const { events } = firstRound(ExitCondition.cases.Command.make({ command }));

  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.SessionCreated.make({ session: session(LEAD) }),
        DomainEvent.cases.SessionPermissionModeChanged.make({
          sessionId: LEAD,
          permissionMode: mode,
        }),
        ...events,
      ]),
  });
});

const loop = Effect.gen(function* () {
  return loopOf((yield* (yield* EventStore).model).constellations.get(CID)!.graph, L)!;
});

/** Waits until the folded Loop passes `test`. */
const settled = Effect.fnUntraced(function* (test: (loop: Loop) => boolean) {
  const store = yield* EventStore;

  yield* wait(() => loop.pipe(Effect.map(test), Effect.provideService(EventStore, store)));
});

test("a complete Round's command runs once and its reading starts the next Round", async () => {
  const command = "lint source";
  const released = Promise.withResolvers<void>();
  const result = Promise.withResolvers<LoopCommandResult>();
  const commands: string[] = [];

  const start: NonNullable<LoopCheckService["start"]> = (input) => {
    commands.push(input.command);

    return {
      pid: 1,
      pgid: 1,
      started: "fixture",
      boot: "fixture",
      release: async () => released.resolve(),
      result: result.promise,
      stop: async () => result.resolve({ exitCode: null, reason: "stopped", output: "" }),
    };
  };

  const processes: LoopProcessHost = {
    boot: () => "fixture",
    state: () => ({ kind: "gone" }),
    scan: async () => {},
    kill: () => {},
    killGroup: async () => {},
  };

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(command, "auto");
        const runner = yield* LoopRunner;

        const store = yield* EventStore;
        const events = yield* store.subscribe({ includeConstellation: true });
        yield* runner.refresh(CID);
        yield* Effect.promise(() => released.promise);

        // A refresh while the command is running must not start it again.
        yield* runner.refresh(CID);
        result.resolve({ exitCode: 1, output: "31 errors", reason: null });
        yield* events.pipe(
          Stream.filter(
            (item) =>
              Predicate.isTagged(item, "Event") &&
              Predicate.isTagged(item.envelope.event, "LoopChecked")
          ),
          Stream.take(1),
          Stream.runDrain
        );
        const after = yield* loop;
        expect(after.round).toBe(2);
        expect(after.rounds[0]).toMatchObject({
          reading: {
            command,
            exitCode: 1,
            count: 31,
          },
          met: false,
          after: "C1",
        });
        // Round 2 has no accepted Attempt yet, so nothing is due and nothing runs again.
        yield* runner.refresh(CID);
        expect(commands).toEqual([command]);
      }).pipe(Effect.provide(world(HOST, processes, 10_000, start)))
    )
  );
});

test("a supervised Lead's Loop stops unchecked instead of running its command", async () => {
  const marker = join(dir, "supervised");

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(`touch ${marker}`, "supervised");
        yield* (yield* LoopRunner).refresh(CID);
        yield* settled((l) => l.status === "unchecked");

        expect((yield* loop).rounds[0]?.reading).toMatchObject({ exitCode: null });
        expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false);
      }).pipe(Effect.provide(world()))
    )
  );
});

test("another Host's Loop is never checked here", async () => {
  const marker = join(dir, "other-host");

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(`touch ${marker}`, "auto");
        const before = asked;
        yield* (yield* LoopRunner).refresh(CID);
        yield* Effect.promise(() => Bun.sleep(50));

        expect(asked).toBe(before);
        expect((yield* loop).rounds[0]?.reading).toBeNull();
        expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false);
      }).pipe(Effect.provide(world(HostId.make("elsewhere"))))
    )
  );
});

/** Decides `command` on the store's own record and commits what it decided. */
const apply = Effect.fnUntraced(function* (...[command, context]: Parameters<typeof decide>) {
  const store = yield* EventStore;
  const decision = decide(command, context, (yield* store.model).constellations.get(CID));

  yield* store.commit({ commandId: null, decide: () => Effect.succeed(decision.events) });

  return (yield* store.model).constellations.get(CID)!.graph;
});

const decide = (
  command: Parameters<typeof decideConstellation>[1],
  context: Parameters<typeof decideConstellation>[2],
  record?: Parameters<typeof decideConstellation>[0]
) => {
  const decision = decideConstellation(record, command, context);

  if (decision.rejection !== null) throw new Error(JSON.stringify(decision.rejection.findings));

  return decision;
};

test("a fix Task accepted while the command runs: that run is discarded and the Round is read again", async () => {
  const log = join(dir, "fenced-runs");
  const go = join(dir, "fenced-go");
  // Each run says it started, waits to be let go, and passes.
  const command = runUntil(log, go);

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(command, "auto");
        const runner = yield* LoopRunner;

        yield* runner.refresh(CID);
        yield* wait(() => Effect.promise(() => Bun.file(log).exists()));

        const fix = draft(F, "loop-fix", session(LEAD).id);

        yield* apply(mapFix, ctx());
        yield* apply(...dispatchOf(fix));
        const claimed = yield* apply(...claimOf(fix));

        yield* apply(...acceptOf(fix, claimed.attempts.find((a) => a.id === fix.id)!.revision));
        // Delivery refreshes on each of those events; the run in flight is not started twice.
        yield* runner.refresh(CID);
        yield* Effect.promise(() => Bun.write(go, ""));
        yield* settled((l) => l.status === "exited");

        // The first run passed on the checkout as it was before the fix Task merged.
        expect(lf(readFileSync(log, "utf8"))).toBe("run\nrun\n");
      }).pipe(Effect.provide(world()))
    )
  );
});

test("the Lead leaves auto while the checkout is prepared: the command never runs", async () => {
  const marker = join(dir, "late-supervised");

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* seed(`touch ${marker}`, "auto");
          const store = yield* EventStore;

          preparing = store
            .commit({
              commandId: null,
              decide: () =>
                Effect.succeed([
                  DomainEvent.cases.SessionPermissionModeChanged.make({
                    sessionId: LEAD,
                    permissionMode: "supervised",
                  }),
                ]),
            })
            .pipe(Effect.orDie);
          yield* (yield* LoopRunner).refresh(CID);
          yield* settled((l) => l.status === "unchecked");

          expect((yield* loop).rounds[0]?.reading).toMatchObject({
            exitCode: null,
            summary: "the lead's permission mode is supervised; it runs in auto or full-access",
          });
          expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false);
        }).pipe(Effect.provide(world()))
      )
    );
  } finally {
    preparing = Effect.void;
  }
});

/** A process in its own group that lives until killed: an earlier Daemon's check, still running. */
const leftBehind = () =>
  Bun.spawn(["sleep", "30"], {
    detached: true,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });

/** What the earlier Daemon recorded of its run: the run, then (`pid`) its process. */
const recorded = Effect.fnUntraced(function* (pid: number | null) {
  const graph = (yield* (yield* EventStore).model).constellations.get(CID)!.graph;
  const run = { taskId: L, round: 1, runId: "left-behind" };

  yield* commitJournal(CID, {
    type: "loopCheckStarted",
    taskId: L,
    round: 1,
    run: {
      id: run.runId,
      basis: { attempts: roundBasis(graph, loopOf(graph, L)!), head: "head" },
    },
    replaces: null,
  }).pipe(Effect.provideService(ConstellationOwner, HOST));

  if (pid !== null)
    yield* commitJournal(CID, {
      type: "loopCheckSpawned",
      ...run,
      process: {
        pid,
        pgid: pid,
        started: startedOf(pid) ?? "unreadable",
        boot: liveLoopProcessHost.boot() ?? "unreadable",
      },
    }).pipe(Effect.provideService(ConstellationOwner, HOST));
});

/** The settlements in the log, as `outcome`. */
const settlements = Effect.gen(function* () {
  const store = yield* EventStore;

  const events = yield* store.readConstellationEvents({
    constellationId: CID,
    after: 0,
    upTo: (yield* store.model).sequence,
  });

  return events.flatMap(({ event }) =>
    Predicate.isTagged(event, "LoopCheckSettled") ? [event.outcome] : []
  );
});

const killed = async (orphan: ReturnType<typeof leftBehind>) => {
  const ended = await Promise.race([orphan.exited, Bun.sleep(2000).then(() => "alive")]);

  return ended === "alive" ? "alive" : endOf(orphan);
};

test("a run an earlier Daemon left behind is killed before the unread Round is checked again", async () => {
  const orphan = leftBehind();

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* seed("exit 1", "auto");
          yield* recorded(orphan.pid);
          expect((yield* loop).rounds[0]?.run?.id).toBe("left-behind");

          // What a restart does: Delivery refreshes every Constellation it owns.
          yield* (yield* LoopRunner).refresh(CID);
          yield* settled((l) => l.round === 2);

          // The new run named the old one to replace it, and its reading moved the Loop on.
          expect((yield* loop).rounds[0]).toMatchObject({ reading: { exitCode: 1 }, run: null });
        }).pipe(Effect.provide(world()))
      )
    );

    expect(await killed(orphan)).toBe(KILLED);
  } finally {
    orphan.kill("SIGKILL");
  }
});

test.each([
  ["its process", { ...liveLoopProcessHost, state: () => ({ kind: "unreadable" as const }) }],
  ["this boot", { ...liveLoopProcessHost, boot: () => null }],
])(
  "a restart that can't read %s neither kills the earlier run nor runs beside it",
  async (name, processes) => {
    const marker = join(dir, `beside-${name.length}`);
    const orphan = leftBehind();

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* seed(`touch ${marker}`, "auto");
            yield* recorded(orphan.pid);

            yield* (yield* LoopRunner).refresh(CID);
            yield* settled((l) => l.status === "unchecked");

            // The Lead is told why; no second run was recorded or spawned.
            expect((yield* loop).rounds[0]?.reading).toMatchObject({
              exitCode: null,
              summary: "an earlier run of it could not be confirmed ended",
            });
            expect(yield* settlements).toEqual([]);
            expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false);
          }).pipe(Effect.provide(world(HOST, processes)))
        )
      );

      // Settling was over before the Loop stopped: the earlier run's process was left as it was.
      expect(startedOf(orphan.pid)).not.toBeNull();
    } finally {
      orphan.kill("SIGKILL");
    }
  }
);

/** Why the Lead's Recheck is refused as the Loop stands, or null. */
const recheckRefusal = Effect.gen(function* () {
  const record = (yield* (yield* EventStore).model).constellations.get(CID);

  return (
    decideConstellation(
      record,
      C.Loop.make({ constellationId: CID, taskId: L, action: LoopAction.cases.Recheck.make({}) }),
      ctx()
    ).rejection?.findings[0]?.code ?? null
  );
});

test("an earlier run that can't be read stays recorded: a recheck waits, and a later refresh settles it", async () => {
  const log = join(dir, "kept-runs");
  const orphan = leftBehind();
  let readable = false;

  const processes: LoopProcessHost = {
    ...liveLoopProcessHost,
    state: (pid) => (readable ? liveLoopProcessHost.state(pid) : { kind: "unreadable" }),
  };

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* seed(shell(`echo run >> ${log}`, `echo run>>${log}`), "auto");
          yield* recorded(orphan.pid);
          const runner = yield* LoopRunner;

          yield* runner.refresh(CID);
          yield* settled((l) => l.status === "unchecked");

          // Nothing was killed, so the run is not forgotten: no second command may start.
          expect((yield* loop).rounds[0]?.run?.id).toBe("left-behind");
          expect(yield* recheckRefusal).toBe("E-LOOP-RUN");
          yield* runner.refresh(CID);
          expect((yield* loop).rounds[0]?.run?.id).toBe("left-behind");
          expect(yield* settlements).toEqual([]);

          // The Host's processes read again: the next refresh ends the run and settles it.
          readable = true;
          yield* runner.refresh(CID);
          yield* settled((l) => l.rounds[0]?.run === null);
          expect(yield* settlements).toEqual(["ended"]);
          expect(yield* recheckRefusal).toBeNull();

          yield* apply(
            C.Loop.make({
              constellationId: CID,
              taskId: L,
              action: LoopAction.cases.Recheck.make({}),
            }),
            ctx()
          );
          yield* runner.refresh(CID);
          yield* settled((l) => l.status === "exited");
        }).pipe(Effect.provide(world(HOST, processes)))
      )
    );

    expect(await killed(orphan)).toBe(KILLED);
    // The command ran once, after the earlier run was confirmed ended.
    expect((await Bun.file(log).text()).trim().split("\n")).toEqual(["run"]);
  } finally {
    orphan.kill("SIGKILL");
  }
});

test("a check that timed out leaves no run recorded: its process was ended, and a recheck may run", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed("sleep 30", "auto");

        yield* (yield* LoopRunner).refresh(CID);
        yield* settled((l) => l.status === "unchecked");

        expect((yield* loop).rounds[0]).toMatchObject({ reading: { exitCode: null }, run: null });
        expect(yield* settlements).toEqual(["ended"]);
        expect(yield* recheckRefusal).toBeNull();
      }).pipe(Effect.provide(world(HOST, liveLoopProcessHost, 150)))
    )
  );
});

test("a run recorded with nothing spawned is replaced after a restart, and the Round is read", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed("exit 1", "auto");
        // The earlier Daemon died between recording the run and spawning it.
        yield* recorded(null);
        expect((yield* loop).rounds[0]?.run).toMatchObject({ id: "left-behind", process: null });

        yield* (yield* LoopRunner).refresh(CID);
        yield* settled((l) => l.round === 2);

        expect((yield* loop).rounds[0]).toMatchObject({ reading: { exitCode: 1 }, run: null });
      }).pipe(Effect.provide(world()))
    )
  );
});

test.each([
  [
    "its Loop ended",
    apply(
      C.Loop.make({
        constellationId: CID,
        taskId: L,
        action: LoopAction.cases.End.make({ reason: "Enough." }),
      }),
      ctx()
    ),
  ],
  ["a fix Task was mapped into its Round", apply(mapFix, ctx())],
])("a restart settles a run recorded before %s, though no check is due", async (_, then) => {
  const marker = join(dir, `swept-${_.length}`);
  const orphan = leftBehind();

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* seed(`touch ${marker}`, "auto");
          yield* recorded(orphan.pid);
          yield* then;

          yield* (yield* LoopRunner).refresh(CID);
          yield* settled((l) => l.rounds[0]?.run === null);

          expect(yield* settlements).toEqual(["ended"]);
          // Nothing was due: the run was ended, not replaced, and the command did not run.
          expect((yield* loop).rounds[0]?.reading).toBeNull();
          expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false);
        }).pipe(Effect.provide(world()))
      )
    );

    expect(await killed(orphan)).toBe(KILLED);
  } finally {
    orphan.kill("SIGKILL");
  }
});

test("a Loop ended while its check runs: the run finishes unread and is settled", async () => {
  const log = join(dir, "ended-runs");
  const go = join(dir, "ended-go");

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(runUntil(log, go), "auto");
        const runner = yield* LoopRunner;

        yield* runner.refresh(CID);
        yield* wait(() => Effect.promise(() => Bun.file(log).exists()));
        yield* apply(
          C.Loop.make({
            constellationId: CID,
            taskId: L,
            action: LoopAction.cases.End.make({ reason: "Enough." }),
          }),
          ctx()
        );
        // This Daemon's own check still runs: its run is not swept from under it.
        yield* runner.refresh(CID);
        expect((yield* loop).rounds[0]?.run?.process).not.toBeNull();

        yield* Effect.promise(() => Bun.write(go, ""));
        yield* settled((l) => l.rounds[0]?.run === null);

        expect(yield* loop).toMatchObject({ status: "ended", rounds: [{ reading: null }] });
        expect(yield* settlements).toEqual(["orphaned"]);
      }).pipe(Effect.provide(world()))
    )
  );
});
