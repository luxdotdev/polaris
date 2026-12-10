/**
 * Handler for `harness.models`: each Harness's Models, asked of the Harness
 * itself through its driver (ENG-202) and cached per Host for the Daemon's
 * lifetime. `refresh` asks again; a failed listing is never cached. Also mounts
 * `harness.commands` (`CommandLists.ts`) and `harness.spinnerVerbs` (claude/spinnerVerbs.ts).
 */
import {
  ClaudeSpinnerVerbs,
  type HarnessKind,
  HarnessModels,
  HarnessUnavailable,
  isKnownHarness,
  ListHarnessCommands,
  ListModels,
  NotFound,
} from "@polaris/protocol";
import { Clock, Context, Effect, Layer } from "effect";
import { RpcGroup } from "effect/rpc";
import { lacksUserAccess } from "../userAccess/index.ts";
import { HarnessRegistry } from "../services.ts";
import { commandLists, notListed } from "./CommandLists.ts";
import { spinnerVerbsHandler } from "./claude/spinnerVerbs.ts";
import { modelListing } from "./modelListing.ts";

export class HarnessRpcs extends RpcGroup.make(
  ListModels,
  ListHarnessCommands,
  ClaudeSpinnerVerbs
) {}

type Listing = Effect.Effect<HarnessModels, NotFound | HarnessUnavailable>;

/** Asks the Harness, through its driver, for its Models. */
const fetchModels = (harness: HarnessKind) =>
  Effect.gen(function* () {
    const registry = yield* HarnessRegistry;

    const driver = yield* registry
      .get(harness)
      .pipe(Effect.mapError(() => new NotFound({ what: "harness", id: harness })));

    const { models, access } = yield* modelListing(driver).pipe(
      Effect.mapError((error) => new HarnessUnavailable({ harness, message: error.message }))
    );

    return new HarnessModels({
      harness,
      models: [...models],
      access,
      switchesModel: driver.capabilities.switchModel,
      backgroundsCommands: driver.capabilities.backgroundCommand === true,
      stopsSubagents: driver.capabilities.stopSubagent === true,
      runsShellCommands: driver.capabilities.shellCommand === true,
      steersAttachments: driver.capabilities.steerAttachments === true,
      fetchedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    });
  });

/** `harness.models` with the per-Host cache; concurrent askers share one listing. */
export const makeModelLists = Effect.gen(function* () {
  const registry = yield* HarnessRegistry;

  /** Each listing with the account it was made for (ENG-1084: access is per account). */
  const cache = new Map<
    HarnessKind,
    { readonly listing: Listing; readonly account: string | null }
  >();

  const accountOf = (harness: HarnessKind) =>
    registry.get(harness).pipe(
      Effect.flatMap((driver) => driver.accountKey ?? Effect.succeed(null)),
      Effect.orElseSucceed(() => null)
    );

  const fresh = (harness: HarnessKind, account: string | null) =>
    Effect.gen(function* () {
      const once = yield* Effect.cached(
        fetchModels(harness).pipe(
          Effect.provideService(HarnessRegistry, registry),
          Effect.tapError(() => Effect.sync(() => cache.delete(harness)))
        )
      );

      cache.set(harness, { listing: once, account });

      return once;
    });

  /** `cacheOnly`: asking a Harness may start its program, so the answer is only what is cached. */
  return Effect.fn("harness.models")(function* (
    { harness, refresh }: typeof ListModels.payloadSchema.Type,
    cacheOnly = false
  ) {
    if (!isKnownHarness(harness)) return yield* new NotFound({ what: "harness", id: harness });
    const account = yield* accountOf(harness);
    const entry = refresh && !cacheOnly ? undefined : cache.get(harness);
    // A listing made for another account would report that account's access.
    const cached = entry?.account === account ? entry.listing : undefined;

    if (cached === undefined && cacheOnly) return yield* notListed(harness);

    return yield* cached ?? (yield* fresh(harness, account));
  });
});

/** One account-aware cache for the Host's RPC and Polaris MCP. */
export class HarnessModelLists extends Context.Service<
  HarnessModelLists,
  Effect.Success<typeof makeModelLists>
>()("polaris/daemon/harness/ModelLists") {
  static readonly layer = Layer.effect(HarnessModelLists, makeModelLists);
}

/** Requires `HarnessRegistry` and its model cache. */
export const HarnessRpcsLive = HarnessRpcs.toLayer(
  Effect.gen(function* () {
    const models = yield* HarnessModelLists;
    const commands = yield* commandLists;

    // Without user access a caller is served the cache alone (ADR 0114).
    return {
      "harness.models": (payload, { client }) =>
        models(payload, lacksUserAccess(client.annotations)),
      "harness.commands": (payload, { client }) =>
        commands(payload, lacksUserAccess(client.annotations)),
      "harness.spinnerVerbs": spinnerVerbsHandler(),
    };
  })
);
