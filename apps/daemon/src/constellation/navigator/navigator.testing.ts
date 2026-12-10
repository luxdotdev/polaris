/** The Navigator tests' store, seeded Workspace and Navigator session, and Constellations. */
import { join } from "node:path";
import {
  AgentSession,
  CommandId,
  ConstellationSettings,
  DomainEvent,
  type HarnessKind,
  ModelId,
  PlanOperation,
  SessionId,
  SetConstellationStateAction,
  type Turn,
  Workspace,
} from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { AT, C, CID, HOST, WS } from "../../engine/constellation.testing.ts";
import type { Availability } from "../../harness/availability/Availability.ts";
import type { HarnessRegistry } from "../../services.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationSessionEffects } from "../delivery/inputs.ts";
import { ConstellationOwner, ConstellationRuntime } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { navigatorLeadId } from "./index.ts";

export const user = { kind: "user" as const };

export const NAV = SessionId.make("navigator");

export const LEAD = navigatorLeadId(CID);

export const navigator = { kind: "session" as const, sessionId: NAV };

export const commandId = (id: string) => CommandId.make(id);

export const seedNavigator = Effect.fnUntraced(function* (
  harness: HarnessKind,
  patch: Pick<Partial<AgentSession>, "subagent"> = {}
) {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: commandId("seed"),
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: new Workspace({
            id: WS,
            path: "/repo",
            name: "test",
            isGitRepo: true,
            worktreeRoot: "/repo.worktrees",
            hidden: false,
            registeredAt: AT,
          }),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: new AgentSession({
            id: NAV,
            workspaceId: WS,
            harness,
            title: "Ship the importer",
            cwd: "/repo/checkout",
            worktreeId: null,
            state: "idle",
            permissionMode: "auto",
            model: ModelId.make("opus"),
            effort: "high",
            parentSessionId: null,
            forkedFromTurnId: null,
            harnessCursor: "navigator-cursor",
            turnCount: 4,
            contextUsage: null,
            lastError: null,
            createdAt: AT,
            updatedAt: AT,
            ...patch,
          }),
        }),
      ]),
  });
});

export const seed = seedNavigator("claude");

export const start = (
  patch: { brief?: string; operations?: ReadonlyArray<PlanOperation> } = {}
) => {
  const base = {
    name: "Importer",
    workspaceId: WS,
    leadSessionId: NAV,
    settings: new ConstellationSettings({ navigator: true }),
  };

  return C.Plan.make({
    constellationId: CID,
    start: patch.brief === undefined ? base : { ...base, brief: patch.brief },
    operations: [...(patch.operations ?? [])],
  });
};

export const setState = (action: SetConstellationStateAction) =>
  C.SetState.make({ constellationId: CID, action });

export const layer = (file: string, ran: Array<Turn>) =>
  Constellations.layer.pipe(
    Layer.provideMerge(EventStore.layerSqlite(file)),
    Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
    Layer.provide(
      Layer.succeed(ConstellationSessionEffects)({
        runTurn: (turn) => Effect.sync(() => void ran.push(turn)),
        canSteer: () => Effect.succeed(false),
        steer: () => Effect.succeed(false),
        retire: () => Effect.void,
        interrupt: () => Effect.void,
      })
    ),
    Layer.provide(
      Layer.succeed(ConstellationRuntime)({
        prepare: () =>
          Effect.succeed({
            attempts: [],
            newLeadSessionId: null,
            claimProbe: null,
            recordedChecks: [],
            leadBranch: "feature/importer",
          }),
        afterCommit: () => Effect.void,
        resumeWorking: () => Effect.void,
      })
    )
  );

export const withStore = async <A>(
  body: (
    run: <B, E>(effect: Effect.Effect<B, E, EventStore | Constellations>) => Promise<B>,
    ran: Array<Turn>,
    dir: string
  ) => Promise<A>,
  harnesses?: Layer.Layer<Availability | HarnessRegistry>
) => {
  const dir = newTempDir("navigator-start-");
  const ran: Array<Turn> = [];

  try {
    const store = layer(join(dir, "s.sqlite"), ran);
    const services = harnesses === undefined ? store : store.pipe(Layer.provide(harnesses));

    return await body(
      (effect) => Effect.runPromise(effect.pipe(Effect.provide(services))),
      ran,
      dir
    );
  } finally {
    removeTempDir(dir);
  }
};

export const rejected = <A, R>(
  effect: Effect.Effect<A, import("@polaris/protocol").ConstellationRejected, R>
) =>
  effect.pipe(
    Effect.flatMap(() => Effect.die("expected a refusal")),
    Effect.catchTag("ConstellationRejected", (error) =>
      Effect.succeed(error.findings.map((f) => f.code))
    )
  );
