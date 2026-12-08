import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Attempt,
  CountSource,
  DomainEvent,
  VulnerabilityLocation,
  type VulnerabilityDraft,
  Workspace,
  type SessionId,
} from "@polaris/protocol";
import { Effect, Layer, Predicate } from "effect";
import { attemptData } from "../constellation/data.ts";
import { countOpen, LoopChecks } from "../constellation/loop/check.ts";
import { loopChecksLayer } from "../constellation/loop/host.ts";
import { L, loopedReview } from "../constellation/sweeps/loop.testing.ts";
import { ONE, TWO, sweepingEvents } from "../constellation/sweeps/testing.ts";
import { ConstellationWorktrees } from "../constellation/worktrees.ts";
import { A, CID, LEAD, WS } from "../engine/constellation.testing.ts";
import { worktreeIdFor } from "../engine/decider.ts";
import { gitText } from "../git/git.ts";
import {
  commitAll,
  HEAVY_GIT_MS,
  makeRepo,
  removeTempDir,
  tempDir,
  write,
} from "../git/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { listed } from "../store/vulnerabilities.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { draft, v } from "./decider.testing.ts";
import { fingerprintsOf } from "./fingerprint.ts";
import { log, sarif } from "./import/import.testing.ts";
import { unchangedCode } from "./preExisting.ts";
import type { Vulnerabilities } from "./service.ts";
import { as, AT, finish, fixtureSession, layerAt, start } from "./service.testing.ts";

const CODE =
  Array.from({ length: 16 }, (_, i) => `export const value${i + 1} = ${i};`).join("\n") + "\n";

const location = (path: string, start: number) =>
  VulnerabilityLocation.cases.Code.make({ path, lines: { start, end: start } });

const found = (session: SessionId, path: string, line: number, known = false) => {
  const recorded: VulnerabilityDraft = {
    ...draft("Missing validation", "high", path),
    locations: [location(path, line)],
    description: "A validation check is missing.",
    attackScenario: "An invalid value can be accepted.",
  };

  return as(
    session,
    VulnerabilityCommand.Record({
      draft: recorded,
      fingerprints: fingerprintsOf(recorded, null),
      known: known ? v(1) : null,
    })
  );
};

const world = Layer.provideMerge(
  Layer.provide(loopChecksLayer, Layer.mock(ConstellationWorktrees)({})),
  layerAt(":memory:")
);

const run = <A, E>(program: Effect.Effect<A, E, EventStore | Vulnerabilities>) =>
  Effect.runPromise(program.pipe(Effect.provide(world)));

const commit = (events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const registered = (root: string, outside: string, cwd: string) =>
  commit([
    DomainEvent.cases.WorkspaceRegistered.make({
      workspace: new Workspace({
        id: WS,
        path: root,
        name: "Repo",
        isGitRepo: true,
        worktreeRoot: outside,
        hidden: false,
        registeredAt: AT,
      }),
    }),
    DomainEvent.cases.SessionCreated.make({
      session: fixtureSession(LEAD, WS, "codex", null, { cwd: root, worktreeId: null }),
    }),
    ...[ONE, TWO].map((id) =>
      DomainEvent.cases.SessionCreated.make({
        session: fixtureSession(id, WS, "codex", null, { cwd, worktreeId: worktreeIdFor(cwd) }),
      })
    ),
  ]);

const placed = (events: ReadonlyArray<DomainEvent>, cwd: string, base: string, changeBase = base) =>
  events.map((event) =>
    Predicate.isTagged(event, "AttemptStarted")
      ? DomainEvent.cases.AttemptStarted.make({
          ...event,
          attempt: new Attempt({
            ...attemptData(event.attempt),
            worktree: cwd,
            base: event.attempt.taskId === A ? changeBase : base,
          }),
        })
      : event
  );

const atMedium = CountSource.cases.OpenVulnerabilities.make({ severity: "medium" });

const count = Effect.gen(function* () {
  const { constellations } = yield* EventStore.use((store) => store.model);
  const graph = constellations.get(CID)?.graph;

  if (graph === undefined) return yield* Effect.die("Missing Constellation");

  return yield* (yield* LoopChecks).count(graph, atMedium, L);
});

const repo = async (use: (root: string, outside: string, base: string) => Promise<void>) => {
  const root = await makeRepo({
    "values.ts": CODE,
    "consumer.ts": "export const enabled = false;\n",
  });

  const outside = tempDir("polaris-label-test-");

  try {
    await use(root, outside, await gitText(root, ["rev-parse", "HEAD"]));
  } finally {
    removeTempDir(outside);
    removeTempDir(root);
  }
};

const refound = (known: boolean) =>
  repo(async (root, outside, base) => {
    const cwd = join(outside, "worker");
    await gitText(root, ["worktree", "add", "--detach", cwd]);
    await run(
      Effect.gen(function* () {
        yield* registered(root, outside, cwd);
        yield* commit(placed(sweepingEvents(), cwd, base));
        yield* start(ONE);
        const before = yield* found(ONE, "values.ts", 5);
        expect(before.vulnerabilities.get(v(1))?.preExisting).toBe(true);
        yield* finish(ONE);

        yield* Effect.promise(async () => {
          write(cwd, "values.ts", `${CODE}export const added = 42;\n`);
          await commitAll(cwd, "Add a value");
        });
        yield* start(ONE);
        const after = yield* found(ONE, "values.ts", 17, known);

        expect(after.vulnerabilities.size).toBe(1);
        expect(after.vulnerabilities.get(v(1))?.preExisting).toBe(false);
        expect(countOpen(listed(after), atMedium).count).toBe(1);
      })
    );
  });

test(
  "V-74: a known record loses its label when found in changed lines",
  () => refound(true),
  HEAVY_GIT_MS
);

test(
  "V-74: a fingerprint match loses its label when found in changed lines",
  () => refound(false),
  HEAVY_GIT_MS
);

const importAt = (cwd: string, line: number) =>
  as(
    ONE,
    VulnerabilityCommand.Import({
      report: sarif(log([{ level: "error", path: "values.ts", line }]), `report-${line}`, cwd),
    })
  );

test(
  "V-74: a report credits the same record and clears its stale label",
  () =>
    repo(async (root, outside, base) => {
      const cwd = join(outside, "worker");
      await gitText(root, ["worktree", "add", "--detach", cwd]);
      await run(
        Effect.gen(function* () {
          yield* registered(root, outside, cwd);
          yield* commit(placed(sweepingEvents(), cwd, base));
          const before = yield* importAt(cwd, 5);
          expect(before.vulnerabilities.get(v(1))?.preExisting).toBe(true);

          yield* Effect.sync(() => write(cwd, "values.ts", `${CODE}export const added = 42;\n`));
          const after = yield* importAt(cwd, 17);
          expect(after.vulnerabilities.size).toBe(1);
          expect(after.vulnerabilities.get(v(1))?.preExisting).toBe(false);
        })
      );
    }),
  HEAVY_GIT_MS
);

test(
  "V-75: the Loop counts a Sweep restarted after abandonment between Rounds",
  () =>
    repo(async (root, outside) => {
      write(root, "values.ts", `${CODE}export const added = 42;\n`);
      const head = await commitAll(root, "Add a value");
      const cwd = join(outside, "worker");
      await gitText(root, ["worktree", "add", "--detach", cwd]);
      const { events, firstDispatch } = loopedReview(2);
      const advance = events.findIndex(Predicate.isTagged("LoopRoundStarted"));
      const placedEvents = placed(events, cwd, head);

      await run(
        Effect.gen(function* () {
          yield* registered(root, outside, cwd);
          yield* commit(placedEvents.slice(0, firstDispatch));
          yield* start(TWO);
          yield* commit(placedEvents.slice(firstDispatch, advance + 1));
          expect(yield* found(TWO, "values.ts", 17).pipe(Effect.flip)).toMatchObject({
            code: "E-SWEEP-ABANDONED",
          });
          yield* start(TWO);
          const restarted = yield* found(TWO, "values.ts", 17);

          expect({
            count: (yield* count)?.count,
            labelled: restarted.vulnerabilities.get(v(1))?.preExisting === true,
          }).toEqual({ count: 1, labelled: false });
        })
      );
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: changed code makes an unchanged location ambiguous, and past EOF never earns a label",
  () =>
    repo(async (root, _outside, base) => {
      const sink = [location("values.ts", 5)];
      const outOfBounds = [location("consumer.ts", 50)];
      const initial = await Effect.runPromise(unchangedCode(root, base, [...sink, ...outOfBounds]));
      expect(initial?.(sink)).toBe(true);
      expect(initial?.(outOfBounds)).toBe(false);
      write(
        root,
        "consumer.ts",
        "import { value5 } from './values';\nexport const enabled = value5;\n"
      );
      await commitAll(root, "Use an existing value in a new entry point");

      const classify = await Effect.runPromise(
        unchangedCode(root, base, [...sink, ...outOfBounds])
      );

      expect([classify?.(sink) === true, classify?.(outOfBounds) === true]).toEqual([false, false]);
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: a Loop created after the reviewed commit counts its findings without a known change base",
  () =>
    repo(async (root, outside) => {
      write(root, "values.ts", `${CODE}export const added = 42;\n`);
      const head = await commitAll(root, "Add a value before planning");
      const cwd = join(outside, "worker");
      await gitText(root, ["worktree", "add", "--detach", cwd]);
      const { events, firstDispatch } = loopedReview(2);

      await run(
        Effect.gen(function* () {
          yield* registered(root, outside, cwd);
          yield* commit(placed(events.slice(0, firstDispatch), cwd, head));
          yield* start(TWO);
          const recorded = yield* found(TWO, "values.ts", 17);
          expect({
            count: (yield* count)?.count,
            labelled: recorded.vulnerabilities.get(v(1))?.preExisting === true,
          }).toEqual({ count: 1, labelled: false });
        })
      );
    }),
  HEAVY_GIT_MS
);

test(
  "V-79: a standalone Worktree's first reflog entry is not a review base",
  () =>
    repo(async (root, outside) => {
      write(root, "values.ts", `${CODE}export const added = 42;\n`);
      await commitAll(root, "Add a value before creating the Worktree");
      const cwd = join(outside, "worker");
      await gitText(root, ["worktree", "add", "--detach", cwd]);

      await run(
        Effect.gen(function* () {
          yield* registered(root, outside, cwd);
          yield* start(ONE);
          const recorded = yield* found(ONE, "values.ts", 17);

          expect(recorded.vulnerabilities.get(v(1))?.preExisting).not.toBe(true);
        })
      );
    }),
  HEAVY_GIT_MS
);

test(
  "the Loop verifies attribution against its accepted change's base, not the sweep checkout's first head",
  () =>
    repo(async (root, outside, changeBase) => {
      write(root, "consumer.ts", "export const enabled = true;\n");
      const head = await commitAll(root, "Enable the new behavior");
      const { events, firstDispatch } = loopedReview(2, { head });
      const running = placed(events.slice(0, firstDispatch), root, head, changeBase);

      await run(
        Effect.gen(function* () {
          yield* registered(root, outside, root);
          yield* commit(running);
          yield* start(TWO);
          const changed = yield* found(TWO, "values.ts", 5);
          expect(changed.vulnerabilities.get(v(1))?.preExisting).not.toBe(true);
          expect((yield* count)?.count).toBe(1);
        })
      );

      write(root, "consumer.ts", "export const enabled = false;\n");
      await commitAll(root, "Restore the original behavior");
      await run(
        Effect.gen(function* () {
          yield* registered(root, outside, root);
          yield* commit(running);
          yield* start(TWO);
          const identical = yield* found(TWO, "values.ts", 5);
          expect(identical.vulnerabilities.get(v(1))?.preExisting).toBe(true);
          expect(yield* count).toMatchObject({
            count: 0,
            remaining: [{ id: v(1), severity: "high", preExisting: true }],
          });

          yield* Effect.sync(() => write(root, "consumer.ts", "export const enabled = true;\n"));
          expect((yield* count)?.count).toBe(1);
        })
      );
    }),
  HEAVY_GIT_MS
);

test(
  "V-79: a tracked path with an index visibility flag cannot establish attribution",
  () =>
    repo(async (root, _outside, base) => {
      const finding = [location("values.ts", 5)];
      await gitText(root, ["update-index", "--assume-unchanged", "consumer.ts"]);
      write(root, "consumer.ts", "export const enabled = true;\n");
      const classify = await Effect.runPromise(unchangedCode(root, base, finding));

      expect(classify?.(finding)).not.toBe(true);
    }),
  HEAVY_GIT_MS
);
