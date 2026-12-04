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
import { CID, HOST, LEAD } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { session, wait } from "../delivery/testing.ts";
import { ConstellationOwner } from "../runtime.ts";
import { LoopChecks } from "./check.ts";
import { firstRound, L } from "./loop.testing.ts";
import { loopOf } from "./model.ts";
import { LoopRunner, loopRunnerLayer } from "./runner.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "polaris-loop-run-")));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** How often a check asked whether the Workspace is trusted: its first step. */
let asked = 0;

const world = (owner = HOST) =>
  loopRunnerLayer.pipe(
    Layer.provide(
      Layer.succeed(LoopChecks)({
        trusted: () => Effect.sync(() => (asked += 1) > 0),
        checkout: () => Effect.succeed(dir),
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
