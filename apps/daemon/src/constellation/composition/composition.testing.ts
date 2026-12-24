import { join } from "node:path";
import {
  type AttemptId,
  type HostId,
  HostResourcesSnapshot,
  type PlanLimit,
} from "@polaris/protocol";
import { Deferred, Effect, Layer } from "effect";
import { Engine, EngineConfig } from "../../engine/Engine.ts";
import { HOST } from "../../engine/constellation.testing.ts";
import {
  fakeEngineParts,
  fakeServices,
  pendingReviewCheckoutGit,
  type FakeDriver,
} from "../../engine/testing.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { HostResources } from "../../resources/index.ts";
import { EventStore } from "../../store/EventStore.ts";
import { UsageIndex } from "../../usage/service.ts";
import { ConstellationLiveness } from "../liveness.ts";
import { ConstellationOwner } from "../runtime.ts";
import { constellationGitLayer } from "../transfers/index.ts";
import { ConstellationHarness } from "./attachments.ts";
import { constellationServices, ResumeAttemptObserved } from "./index.ts";

export const compositionResources = (
  acquireWorker: HostResources["Service"]["acquireWorker"] = () => Effect.void
) =>
  Layer.mock(HostResources, {
    acquireWorker,
    get: Effect.succeed(
      HostResourcesSnapshot.make({
        resources: [],
        resourceLeases: [],
        waiting: [],
        overdueLeaseIds: [],
        workerCap: { cap: 1, default: 1, working: 0, waiting: 0 },
      })
    ),
  });

export const compositionOn = (
  root: string,
  {
    driver,
    resources = compositionResources(),
    seed = Effect.void,
    host = HOST,
    limits = [],
  }: {
    readonly driver: FakeDriver;
    readonly resources?: Layer.Layer<HostResources>;
    readonly seed?: Effect.Effect<void, never, EventStore>;
    /** Which Host this Daemon is, for a test with two (default: the owner). */
    readonly host?: HostId;
    /** The Plan Limits this Host knows. */
    readonly limits?: ReadonlyArray<PlanLimit>;
  }
) => {
  const base = Layer.mergeAll(
    constellationGitLayer(join(root, "transfers.sqlite")),
    McpTokens.layer(join(root, "mcp.sqlite")),
    ConstellationLiveness.layer,
    resources,
    Layer.succeed(ConstellationOwner)(host),
    Layer.mock(UsageIndex, {
      planLimits: Effect.succeed(limits),
      cachedPlanLimits: Effect.succeed([]),
    }),
    fakeServices(fakeEngineParts().fakes, [driver]),
    pendingReviewCheckoutGit,
    Layer.succeed(EngineConfig)({ idleTimeout: "1 hour", checkpointSweepInterval: null })
  ).pipe(Layer.provideMerge(EventStore.layerSqlite(join(root, "state.sqlite"))));

  const attachments = ConstellationHarness.layer.pipe(Layer.provideMerge(base));
  const seeded = Layer.effectDiscard(seed).pipe(Layer.provideMerge(attachments));
  const engine = Engine.layer.pipe(Layer.provideMerge(seeded));

  return constellationServices.pipe(Layer.provideMerge(engine));
};

/** Fence one Attempt on one boot. The observer is installed before the Layers are built. */
export const observeResume = Effect.fnUntraced(function* (attemptId: AttemptId) {
  const done = yield* Deferred.make<void>();

  return {
    layer: Layer.succeed(ResumeAttemptObserved)((id) =>
      id === attemptId ? Deferred.succeed(done, undefined).pipe(Effect.asVoid) : Effect.void
    ),
    await: Deferred.await(done).pipe(Effect.timeout("10 seconds")),
  };
});
