import { expect, test } from "bun:test";
import {
  AgentSession,
  CommandId,
  CountSource,
  DomainEvent,
  ExitCondition,
  type Severity,
  SessionId,
  Workspace,
  WorkspaceId,
  WorktreeId,
} from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { CID, HOST, LEAD, WS } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { patchVulnerability } from "../../store/vulnerabilities.ts";
import { VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import { draft, USER, v } from "../../vulnerabilities/decider.testing.ts";
import { fingerprintsOf } from "../../vulnerabilities/fingerprint.ts";
import { as, fix, fixtureSession, start } from "../../vulnerabilities/service.testing.ts";
import { Vulnerabilities } from "../../vulnerabilities/service.ts";
import { wait } from "../delivery/testing.ts";
import { ConstellationOwner } from "../runtime.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { loopChecksLayer } from "./host.ts";
import { firstRound, L } from "./loop.testing.ts";
import { loopStatusLines } from "./format.ts";
import { loopOf } from "./model.ts";
import { LoopRunner, loopRunnerLayer } from "./runner.ts";

const AWAY = WorkspaceId.make("ws-away");

const OUTSIDER = SessionId.make("outsider");

const OTHER_TREE = SessionId.make("other-worktree");

const AT = "2026-12-04T10:00:00.000Z";

const workspace = (id: WorkspaceId) =>
  new Workspace({
    id,
    path: `/code/${id}`,
    name: id,
    isGitRepo: false,
    worktreeRoot: `/code/${id}.worktrees`,
    hidden: false,
    registeredAt: AT,
  });

const outsider = new AgentSession({
  id: OUTSIDER,
  workspaceId: AWAY,
  harness: "codex",
  title: OUTSIDER,
  cwd: `/code/${AWAY}`,
  worktreeId: null,
  state: "idle",
  permissionMode: "supervised",
  model: "gpt-6.1-sol",
  effort: null,
  parentSessionId: null,
  forkedFromTurnId: null,
  harnessCursor: null,
  turnCount: 0,
  contextUsage: null,
  lastError: null,
  createdAt: AT,
  updatedAt: AT,
});

/** The Host's own checks over a real store: a count needs no checkout. */
const world = loopRunnerLayer.pipe(
  Layer.provide(loopChecksLayer),
  Layer.provide(Layer.mock(ConstellationWorktrees)({})),
  Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
  Layer.provideMerge(Layer.provideMerge(Vulnerabilities.layer, EventStore.layerSqlite(":memory:")))
);

const noHigh = ExitCondition.cases.Count.make({
  of: CountSource.cases.OpenVulnerabilities.make({ severity: "high" }),
  atMost: 0,
});

/** Two Workspaces with a session each, and a count Loop in WS whose first Round is complete. */
const seed = Effect.gen(function* () {
  const store = yield* EventStore;

  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({ workspace: workspace(WS) }),
        DomainEvent.cases.WorkspaceRegistered.make({ workspace: workspace(AWAY) }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(LEAD, WS, "codex", "gpt-6.1-sol"),
        }),
        DomainEvent.cases.SessionCreated.make({ session: outsider }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(OTHER_TREE, WS, "codex", null, {
            cwd: `/code/${WS}.worktrees/other`,
            worktreeId: WorktreeId.make("other"),
          }),
        }),
        ...firstRound(noHigh).events,
      ]),
  });
});

const record = (sessionId: SessionId, title: string, severity: Severity) => {
  const recorded = draft(title, severity, `src/${title}.ts`);

  return as(
    sessionId,
    VulnerabilityCommand.Record({
      draft: recorded,
      fingerprints: fingerprintsOf(recorded, null),
      known: null,
    })
  );
};

const loop = Effect.gen(function* () {
  return loopOf((yield* (yield* EventStore).model).constellations.get(CID)!.graph, L)!;
});

const checked = Effect.gen(function* () {
  const store = yield* EventStore;

  yield* (yield* LoopRunner).refresh(CID);
  yield* wait(() =>
    loop.pipe(
      Effect.map((l) => l.rounds[0]?.reading != null),
      Effect.provideService(EventStore, store)
    )
  );

  return yield* loop;
});

test("a count Loop reads its checkout’s open Vulnerabilities at or above the Severity", async () => {
  const after = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        yield* start(LEAD);
        yield* start(OUTSIDER);
        yield* start(OTHER_TREE);
        yield* record(LEAD, "injection", "critical");
        yield* record(LEAD, "traversal", "high");
        yield* record(LEAD, "verbose-errors", "medium");
        // A recorded fix is a claim no later Sweep has confirmed: the Vulnerability stays open.
        yield* fix(LEAD, v(2));
        // Another Workspace's Vulnerability is not this Loop's to count.
        yield* record(OUTSIDER, "elsewhere", "critical");
        yield* record(OTHER_TREE, "unrelated checkout", "critical");

        return yield* checked;
      }).pipe(Effect.provide(world))
    )
  );

  expect(after.rounds[0]).toMatchObject({
    reading: {
      count: 2,
      breakdown: [
        { severity: "critical", count: 1 },
        { severity: "high", count: 1 },
      ],
      summary: null,
    },
    met: false,
  });
  expect(after).toMatchObject({ status: "running", round: 2 });
});

test("a count Loop exits and reports pre-existing Vulnerabilities alongside open Lows", async () => {
  const after = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        yield* start(LEAD);
        yield* record(LEAD, "injection", "high");
        yield* record(LEAD, "verbose-errors", "low");
        // The user's dismissal closes it; what is left open is below the Severity.
        yield* (yield* Vulnerabilities).command({
          workspaceId: WS,
          caller: USER,
          commandId: CommandId.make("dismiss"),
          command: VulnerabilityCommand.Dismiss({
            vulnerabilityId: v(1),
            reason: "false-positive",
            note: null,
          }),
        });

        const store = yield* EventStore;

        yield* store.commit({
          commandId: null,
          decide: (model) => {
            const first = model.vulnerabilities?.get(WS)?.vulnerabilities.get(v(1));

            if (first === undefined) return Effect.die("Missing seeded Vulnerability");

            return Effect.succeed([
              DomainEvent.cases.VulnerabilityRecorded.make({
                vulnerability: patchVulnerability(first, {
                  id: v(3),
                  preExisting: true,
                  status: "open",
                  dismissal: null,
                }),
              }),
            ]);
          },
        });

        return yield* checked;
      }).pipe(Effect.provide(world))
    )
  );

  expect(after.rounds[0]).toMatchObject({ reading: { count: 0 }, met: true });
  expect(after.status).toBe("exited");
  expect(loopStatusLines(after).join("\n")).toContain(
    "Still open: V-2 (Low), V-3 (High, pre-existing)."
  );
});

test("a Workspace with no Vulnerability recorded counts none, and the Loop exits", async () => {
  const after = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;

        return yield* checked;
      }).pipe(Effect.provide(world))
    )
  );

  expect(after.rounds[0]?.reading).toMatchObject({ count: 0, summary: null });
  expect(after.status).toBe("exited");
});
