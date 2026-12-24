import { ConstellationCommand, ConstellationRpcs } from "@polaris/protocol";
import { Context, Effect, Match, Option, Stream } from "effect";
import type { Rpc } from "effect/rpc";
import type { ConstellationBinding } from "../engine/constellation.inputs.ts";
import { ClientCapabilities } from "../engine/rpc.ts";
import { getDefaults, setDefaults } from "./defaults.ts";
import { finding, refusal } from "./decision.ts";
import { forClient } from "./logbook/index.ts";
import { Constellations } from "./service.ts";
import { ConstellationStatsService } from "./stats/index.ts";
import { observeWorkerHost } from "./recovery.ts";
import { EventStore } from "../store/EventStore.ts";
import { ConstellationRuntime } from "./runtime.ts";
import { startWorker } from "./startWorker.ts";
import { RemoteWorkers } from "./transfers/assignments.ts";
import { actorOf } from "../transport/actor.ts";
import { holdsUserAccess } from "../userAccess/index.ts";
import { RequestShare } from "../shares/connection.ts";

/** Only the authenticated transport sets this annotation. Unbound connections read as the user. */
export class ConstellationCaller extends Context.Service<
  ConstellationCaller,
  ConstellationBinding
>()("polaris/daemon/constellation/Caller") {}

const caller = (annotations: Context.Context<never>): ConstellationBinding =>
  Context.getOrUndefined(annotations, ConstellationCaller) ?? { kind: "user" };

/**
 * Who changes a Constellation's state: an agent's connection never counts as the user, so it can't
 * resume what the user paused (V-413), even if the transport's gate let it through.
 */
const stateCaller = (client: Rpc.ServerClient) =>
  Match.value(actorOf(client)).pipe(
    Match.when({ kind: "user" }, () => Effect.succeed(caller(client.annotations))),
    Match.when({ kind: "agentSession" }, ({ sessionId }) =>
      Effect.succeed<ConstellationBinding>({ kind: "session", sessionId })
    ),
    Match.when({ kind: "agentUnattributed" }, () =>
      Effect.fail(
        refusal(undefined, [
          finding(
            "E-AUTHORITY",
            "This agent's session can't be identified, so it can't change a Constellation's state",
            "Use the session's own set_state tool, or leave it to the user."
          ),
        ])
      )
    ),
    Match.exhaustive
  );

const announced = (annotations: Context.Context<never>) =>
  Context.getOrUndefined(annotations, ClientCapabilities) ?? [];

/** The caller, with the Teammate when a Share's gate admitted the request as the user's. */
export const actingCaller = (annotations: Context.Context<never>) =>
  Effect.map(Effect.serviceOption(RequestShare), (share): ConstellationBinding => {
    const binding = caller(annotations);

    return Option.isSome(share) && binding.kind === "user"
      ? { kind: "user", actor: share.value.actor }
      : binding;
  });

/**
 * The user, for what changes the Host: a binding that says so, or a connection the user gate
 * admitted. An unbound connection the gate never saw is refused.
 */
export const isUserCaller = (annotations: Context.Context<never>): boolean => {
  const binding = Context.getOrUndefined(annotations, ConstellationCaller);

  return binding === undefined ? holdsUserAccess(annotations) : binding.kind === "user";
};

export const ConstellationRpcHandlers = ConstellationRpcs.toLayer(
  Effect.gen(function* () {
    const graphs = yield* Constellations;
    const stats = yield* ConstellationStatsService;
    const store = yield* EventStore;
    const runtime = yield* ConstellationRuntime;
    const workers = yield* RemoteWorkers;
    const C = ConstellationCommand.cases;

    return {
      "constellation.connection": ({ hostId, offline }, { client }) =>
        caller(client.annotations).kind === "user"
          ? observeWorkerHost(hostId, offline).pipe(
              Effect.catchTag("ServiceError", () =>
                Effect.fail(
                  refusal(undefined, [
                    finding(
                      "E-CONNECTION",
                      "Could not record the Host observation",
                      "Retry when the owning Host is available."
                    ),
                  ])
                )
              )
            )
          : Effect.fail(
              refusal(undefined, [
                finding(
                  "E-AUTHORITY",
                  "Only the authenticated Client observes Host Connection State",
                  "Use the Desktop App connection."
                ),
              ])
            ),
      "constellation.defaults.get": () =>
        getDefaults.pipe(Effect.map((settings) => ({ settings }))),
      "constellation.defaults.set": ({ settings }, { client }) =>
        isUserCaller(client.annotations)
          ? setDefaults(settings)
          : Effect.fail(
              refusal(undefined, [
                finding("E-AUTHORITY", "Only the user can change defaults", "Use Settings."),
              ])
            ),
      "constellation.plan": ({ commandId, ...payload }, { client }) =>
        graphs.command(caller(client.annotations), commandId, C.Plan.make(payload)),
      "constellation.dispatch": ({ commandId, ...payload }, { client }) =>
        Effect.flatMap(actingCaller(client.annotations), (binding) =>
          graphs.command(binding, commandId, C.Dispatch.make(payload))
        ),
      "constellation.review": ({ commandId, ...payload }, { client }) =>
        Effect.flatMap(actingCaller(client.annotations), (binding) =>
          graphs.command(binding, commandId, C.Review.make(payload))
        ),
      "constellation.answer": ({ commandId, ...payload }, { client }) =>
        Effect.flatMap(actingCaller(client.annotations), (binding) =>
          graphs.command(binding, commandId, C.Answer.make(payload))
        ),
      "constellation.message": ({ commandId, ...payload }, { client }) =>
        Effect.flatMap(actingCaller(client.annotations), (binding) =>
          graphs.command(binding, commandId, C.Message.make(payload))
        ),
      "constellation.set_state": ({ commandId, ...payload }, { client }) =>
        Effect.flatMap(stateCaller(client), (binding) =>
          graphs.command(binding, commandId, C.SetState.make(payload))
        ),
      "constellation.loop": ({ commandId, ...payload }, { client }) =>
        graphs.command(caller(client.annotations), commandId, C.Loop.make(payload)),
      "constellation.worker.block": ({ commandId, ...payload }, { client }) =>
        graphs.command(caller(client.annotations), commandId, C.WorkerBlock.make(payload)),
      "constellation.worker.claim": ({ commandId, ...payload }, { client }) =>
        graphs.command(caller(client.annotations), commandId, C.WorkerClaim.make(payload)),
      "constellation.worker.ask": ({ commandId, ...payload }, { client }) =>
        graphs.command(caller(client.annotations), commandId, C.WorkerAsk.make(payload)),
      "constellation.worker.progress": ({ commandId, ...payload }, { client }) =>
        graphs.command(caller(client.annotations), commandId, C.WorkerProgress.make(payload)),
      "constellation.worker.propose": ({ commandId, ...payload }, { client }) =>
        graphs.command(caller(client.annotations), commandId, C.WorkerPropose.make(payload)),
      "constellation.worker.message": ({ commandId, ...payload }, { client }) =>
        graphs.command(caller(client.annotations), commandId, C.WorkerMessage.make(payload)),
      "constellation.worker.start": ({ constellationId, attemptId }, { client }) =>
        startWorker(caller(client.annotations), constellationId, attemptId).pipe(
          Effect.provideService(EventStore, store),
          Effect.provideService(ConstellationRuntime, runtime),
          Effect.provideService(RemoteWorkers, workers)
        ),
      "constellation.status": ({ constellationId, json, since }, { client }) =>
        graphs.status(
          caller(client.annotations),
          constellationId,
          json === true,
          since === undefined ? {} : { since }
        ),
      "constellation.stats": ({ constellationId }, { client }) =>
        stats.get(caller(client.annotations), constellationId),
      "constellation.subscribe": ({ constellationId, afterSequence }, { client }) =>
        graphs.subscribe(
          caller(client.annotations),
          constellationId,
          afterSequence,
          announced(client.annotations)
        ),
      "constellation.logbook.note": ({ commandId, ...payload }, { client }) =>
        Effect.flatMap(actingCaller(client.annotations), (binding) =>
          graphs.command(binding, commandId, C.Note.make(payload))
        ),
      "constellation.logbook.read": (scope, { client }) =>
        Effect.map(
          graphs.logbook.read(caller(client.annotations), scope),
          forClient(announced(client.annotations))
        ),
      "constellation.logbook.subscribe": (scope, { client }) =>
        Stream.map(
          graphs.logbook.subscribe(caller(client.annotations), scope),
          forClient(announced(client.annotations))
        ),
    };
  })
);
