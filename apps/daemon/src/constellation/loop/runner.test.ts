import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DomainEvent,
  ExitCondition,
  HostId,
  type Loop,
  type PermissionMode,
} from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { CID, HOST, LEAD, ctx, draft } from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import { EventStore } from "../../store/EventStore.ts";
import { commitJournal } from "../delivery/journal.ts";
import { session, wait } from "../delivery/testing.ts";
import { ConstellationOwner } from "../runtime.ts";
import { LoopChecks } from "./check.ts";
import { acceptOf, claimOf, dispatchOf, F, firstRound, L, mapFix } from "./loop.testing.ts";
import { loopOf, roundBasis } from "./model.ts";
import { startedOf } from "./process.ts";
import { LoopRunner, loopRunnerLayer } from "./runner.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "polaris-loop-run-")));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** How often a check asked whether the Workspace is trusted: its first step. */
let asked = 0;

/** What happens while the Loop's checkout is prepared: the wait a check can sit in. */
let preparing: Effect.Effect<void> = Effect.void;

const world = (owner = HOST) =>
  loopRunnerLayer.pipe(
    Layer.provide(
      Layer.succeed(LoopChecks)({
        trusted: () => Effect.sync(() => (asked += 1) > 0),
        checkout: () => Effect.suspend(() => preparing).pipe(Effect.as(dir)),
        head: () => Effect.succeed("head"),
        count: () => Effect.succeed(null),
        timeoutMs: 10_000,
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
  const log = join(dir, "runs");

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed(`echo run >> ${log}; echo "31 errors"; exit 1`, "auto");
        const runner = yield* LoopRunner;

        // Every graph event refreshes: a second one while the command runs starts nothing.
        yield* runner.refresh(CID);
        yield* runner.refresh(CID);
        yield* settled((l) => l.round === 2);

        const after = yield* loop;

        expect(after.rounds[0]).toMatchObject({
          reading: {
            command: `echo run >> ${log}; echo "31 errors"; exit 1`,
            exitCode: 1,
            count: 31,
          },
          met: false,
          after: "C1",
        });
        // Round 2 has no accepted Attempt yet, so nothing is due and nothing runs again.
        yield* runner.refresh(CID);
        yield* Effect.promise(() => Bun.sleep(50));
        expect(readFileSync(log, "utf8")).toBe("run\n");
      }).pipe(Effect.provide(world()))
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
  const command = `echo run >> ${log}; while [ ! -f ${go} ]; do sleep 0.02; done; exit 0`;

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
        expect(readFileSync(log, "utf8")).toBe("run\nrun\n");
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

test("a run an earlier Daemon left behind is killed before the unread Round is checked again", async () => {
  // The previous Daemon's check: still running, in its own group, recorded and never read.
  const orphan = Bun.spawn(["sleep", "30"], {
    detached: true,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* seed("exit 1", "auto");
          const store = yield* EventStore;
          const graph = (yield* store.model).constellations.get(CID)!.graph;

          yield* commitJournal(CID, {
            type: "loopCheckStarted",
            taskId: L,
            round: 1,
            run: {
              id: "left-behind",
              pid: orphan.pid,
              pgid: orphan.pid,
              started: startedOf(orphan.pid) ?? "",
              basis: { attempts: roundBasis(graph, loopOf(graph, L)!), head: "head" },
            },
            replaces: null,
          }).pipe(Effect.provideService(ConstellationOwner, HOST));
          expect((yield* loop).rounds[0]?.run?.id).toBe("left-behind");

          // What a restart does: Delivery refreshes every Constellation it owns.
          yield* (yield* LoopRunner).refresh(CID);
          yield* settled((l) => l.round === 2);

          // The new run named the old one to replace it, and its reading moved the Loop on.
          expect((yield* loop).rounds[0]).toMatchObject({ reading: { exitCode: 1 }, run: null });
        }).pipe(Effect.provide(world()))
      )
    );

    const ended = await Promise.race([orphan.exited, Bun.sleep(2000).then(() => "alive")]);

    expect(ended).not.toBe("alive");
    expect(orphan.signalCode).toBe("SIGKILL");
  } finally {
    orphan.kill("SIGKILL");
  }
});
