import {
  Attempt,
  CountSource,
  DomainEvent,
  type SessionId,
  VulnerabilityLocation,
  type VulnerabilityDraft,
  Workspace,
} from "@polaris/protocol";
import { Effect, Layer, Predicate } from "effect";
import { attemptData } from "../constellation/data.ts";
import { LoopChecks } from "../constellation/loop/check.ts";
import { loopChecksLayer } from "../constellation/loop/host.ts";
import { L } from "../constellation/sweeps/loop.testing.ts";
import { ONE, TWO } from "../constellation/sweeps/testing.ts";
import { ConstellationWorktrees } from "../constellation/worktrees.ts";
import { A, CID, LEAD, WS } from "../engine/constellation.testing.ts";
import { worktreeIdFor } from "../engine/decider.ts";
import { gitText } from "../git/git.ts";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- makeRepo creates a scratch Git fixture, not an Effect service.
import { makeRepo, removeTempDir, tempDir } from "../git/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { draft, v } from "./decider.testing.ts";
import { fingerprintsOf } from "./fingerprint.ts";
import type { Vulnerabilities } from "./service.ts";
import { as, AT, fixtureSession, layerAt, start } from "./service.testing.ts";

export const CODE =
  Array.from({ length: 16 }, (_, i) => `export const value${i + 1} = ${i};`).join("\n") + "\n";

export const location = (path: string, start: number) =>
  VulnerabilityLocation.cases.Code.make({ path, lines: { start, end: start } });

export const found = (session: SessionId, path: string, line: number, known = false) => {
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

/** The other pair finds the same spots in the same Round: the label's second party (ENG-1806). */
export const foundByOtherPair = Effect.fnUntraced(function* (
  ...spots: ReadonlyArray<readonly [path: string, line: number]>
) {
  yield* start(ONE);

  for (const [path, line] of spots) yield* found(ONE, path, line);
});

/** The Lead agrees that record `id` is pre-existing. */
export const leadAgrees = (id: number) =>
  as(
    LEAD,
    VulnerabilityCommand.AgreePreExisting({
      vulnerabilityId: v(id),
      note: "The cited code is older than this work.",
    })
  );

const world = Layer.provideMerge(
  Layer.provide(loopChecksLayer, Layer.mock(ConstellationWorktrees)({})),
  layerAt(":memory:")
);

export const run = <A, E>(program: Effect.Effect<A, E, EventStore | Vulnerabilities>) =>
  Effect.runPromise(program.pipe(Effect.provide(world)));

export const commit = (events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

export const registered = (root: string, outside: string, cwd: string) =>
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

export const placed = (
  events: ReadonlyArray<DomainEvent>,
  cwd: string,
  base: string,
  changeBase = base
) =>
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

export const atMedium = CountSource.cases.OpenVulnerabilities.make({ severity: "medium" });

export const count = Effect.gen(function* () {
  const { constellations } = yield* EventStore.use((store) => store.model);
  const graph = constellations.get(CID)?.graph;

  if (graph === undefined) return yield* Effect.die("Missing Constellation");

  return yield* (yield* LoopChecks).count(graph, atMedium, L);
});

export const repo = async (use: (root: string, outside: string, base: string) => Promise<void>) => {
  const root = await makeRepo({
    "README.md": "Original notes\n",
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
