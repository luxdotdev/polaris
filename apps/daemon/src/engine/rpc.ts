/**
 * Handlers for the engine's RPCs: `dispatch`, `subscribeHost`,
 * `subscribeSession`, `session.turns`, `session.terminalCommand`, `review.checkoutStatus` and the auto-archive settings. The transport mounts
 * `EngineRpcHandlers` next to the other modules' handlers when it builds the
 * `DaemonRpcs` server:
 *
 *   RpcServer.layer(DaemonRpcs).pipe(
 *     Layer.provide(EngineRpcHandlers),
 *     Layer.provide(OtherHandlers), ...)
 *
 * The device label for `ApprovalResolved.resolvedBy` comes from the Client's
 * `hello`: the hello handler annotates the connection with
 * `options.client.annotate(DeviceLabel, payload.deviceLabel)`, and the
 * Client's capabilities with `ClientCapabilities` (only Clients that announced
 * `session.live-items` get `ItemProgress` on session streams).
 */
import {
  type Capability,
  type SubscribeSession,
  type Command,
  type CommandId,
  decideAccess,
  CommandRejected,
  DaemonRpcs,
  ExtensionDaemonRpcs,
  NotFound,
  type ReadTurns,
  SCHEDULES_CAPABILITY,
  type SessionId,
  type SubscribeHost,
  SecretRejected,
  Starter,
} from "@polaris/protocol";
import { Context, Effect, Layer, Option, Stream, Predicate, Result } from "effect";
import type { Rpc } from "effect/rpc";
import { actorOf as connectionActorOf } from "../transport/actor.ts";
import { deviceOf } from "../linkedDevices/connection.ts";
import { actorOf, pairingOf } from "../extensions/connection.ts";
import { RequestShare, teammateOf } from "../shares/connection.ts";
import { opaqueAgentCommand, reservedReceiptNamespace } from "../store/receipts.ts";
import { Engine } from "./Engine.ts";
import type { ReachStore } from "../git/attribution/reaching.ts";
import { EventStore } from "../store/EventStore.ts";
import { hasMemoryOwnerAuthority } from "../sharedMemory/ownerApproval.ts";
import { isMemoryDecision } from "../sharedMemory/decisionAuthority.ts";
import { hostItemsFor, sessionItemsFor } from "./limitedCompat.ts";
import { actorHostItemsFor, actorSessionItemsFor, actorTurnPageFor } from "./actorCompat.ts";
import { planHostItemsFor, planSessionItemsFor } from "./planCompat.ts";
import {
  triggerHostItemsFor,
  triggerSessionItemsFor,
  triggerTurnPageFor,
} from "./triggerCompat.ts";

/** Client-declared presentation name; used only for Starter metadata, never authority. */
export class ClientName extends Context.Service<ClientName, string>()(
  "polaris/daemon/engine/ClientName"
) {}

/** Per-connection annotation set by the `hello` handler. */
export class DeviceLabel extends Context.Service<DeviceLabel, string>()(
  "polaris/daemon/engine/DeviceLabel"
) {}

/** Per-connection annotation set by the `hello` handler: what the Client understands. */
export class ClientCapabilities extends Context.Service<
  ClientCapabilities,
  ReadonlyArray<Capability>
>()("polaris/daemon/engine/ClientCapabilities") {}

export const UNKNOWN_DEVICE = "Unknown device";

/** Everything the Client announced in its `hello`. */
const announcedAll = (annotations: Context.Context<never>): ReadonlyArray<Capability> =>
  Context.getOrUndefined(annotations, ClientCapabilities) ?? [];

/** Whether the Client announced `capability` in its `hello`. */
const announced = (annotations: Context.Context<never>, capability: Capability) =>
  announcedAll(annotations).includes(capability);

/** Both rewrites in order; null when neither applies. */
const composeCompat = <A>(first: ((a: A) => A) | null, second: ((a: A) => A) | null) =>
  first === null ? second : second === null ? first : (a: A) => second(first(a));

export const dispatchForClient = (
  engine: Engine["Service"],
  client: Rpc.ServerClient,
  {
    commandId,
    command,
  }: {
    commandId: CommandId;
    command: Command;
  },
  authorized = false
) =>
  Effect.gen(function* () {
    // A Teammate acts through the Share its gate chose, as that Share's person and Grant.
    const share = Option.getOrNull(yield* Effect.serviceOption(RequestShare));

    if (share === null && teammateOf(client) !== null)
      return yield* new CommandRejected({
        commandId,
        reason: "This connection acts through a Share, and none covers the command",
      });

    const refusal = decideAccess(
      pairingOf(client),
      "dispatch",
      command._tag,
      Predicate.isTagged(command, "StartSession") ? command.permissionMode : null
    );

    if (refusal !== null) return yield* refusal;
    const connectionActor = connectionActorOf(client);

    // A reserved id stays as sent, so the Engine refuses it.
    const committed =
      connectionActor.kind === "agentSession" && reservedReceiptNamespace(commandId) === undefined
        ? opaqueAgentCommand(connectionActor.sessionId, { commandId, command })
        : { commandId, command };

    const sent = engine.dispatch({
      agentSessionId:
        connectionActor.kind === "agentSession" ? connectionActor.sessionId : undefined,
      agentAuthorized: authorized && connectionActor.kind === "agentSession",
      starter:
        connectionActor.kind === "user" &&
        pairingOf(client) === null &&
        share === null &&
        Context.getOrUndefined(client.annotations, ClientName) === "polaris-cli"
          ? Starter.cases.Cli.make({})
          : Starter.cases.User.make({}),
      ...committed,
      deviceLabel: Context.getOrUndefined(client.annotations, DeviceLabel) ?? UNKNOWN_DEVICE,
      actor: share?.actor ?? actorOf(client),
      extensionGrant: share?.grant ?? pairingOf(client)?.grant ?? null,
      shareRole: share?.role ?? null,
      memoryOwner:
        Predicate.isTagged(command, "RespondToApproval") && isMemoryDecision(command.requestId)
          ? () =>
              share === null &&
              pairingOf(client) === null &&
              teammateOf(client) === null &&
              deviceOf(client) === null &&
              hasMemoryOwnerAuthority(client.annotations)
          : undefined,
    });

    // The caller knows its command by the id it sent.
    return yield* Effect.catchTag(sent, "CommandRejected", ({ reason }) =>
      Effect.fail(new CommandRejected({ commandId, reason }))
    );
  });

const DispatchHandler = ExtensionDaemonRpcs.toLayerHandler(
  "dispatch",
  Effect.map(
    Engine,
    (engine) =>
      (input, { client }) =>
        dispatchForClient(engine, client, input, true)
  )
);

const ProvideSecretHandler = DaemonRpcs.toLayerHandler(
  "secret.provide",
  Effect.gen(function* () {
    const engine = yield* Engine;

    return ({ sessionId, requestId, value }, { client }) =>
      engine
        .provideSecret(
          sessionId,
          requestId,
          value,
          Context.getOrUndefined(client.annotations, DeviceLabel) ?? UNKNOWN_DEVICE
        )
        .pipe(
          Effect.catchTag("ServiceError", () =>
            Effect.fail(
              new SecretRejected({
                reason: "storage",
                message: "The Host couldn't record the answer. Try again.",
              })
            )
          )
        );
  })
);

/** Paired-Sweep confinement for agent readers (V-421), loaded on the first agent read, never at startup. */
const sweepFeeds = Effect.promise(() => import("../constellation/sweeps/feeds.ts"));

/** The read model a feed checks its reader's visibility against (`feeds.ts`, V-421). */
type FeedModels = EventStore["Service"]["model"];

/** What a feed reads of the store: the model, and for a Teammate what others did in the checkout. */
type FeedStore = Pick<EventStore["Service"], "model"> & ReachStore;

/** `subscribeHost` as `client` is served it: an agent reader sees only what its pairing allows. */
export const hostFeed = (
  engine: Pick<Engine["Service"], "subscribeHost">,
  client: Rpc.ServerClient,
  models: FeedModels,
  afterSequence: (typeof SubscribeHost.payloadSchema.Type)["afterSequence"]
) => {
  const capabilities = hostFeedCapabilities(client);
  const reader = connectionActorOf(client);

  const compat = composeCompat(
    composeCompat(
      composeCompat(hostItemsFor(capabilities), actorHostItemsFor(capabilities)),
      planHostItemsFor(capabilities)
    ),
    triggerHostItemsFor(capabilities)
  );

  const items = engine.subscribeHost(afterSequence, {
    subagents: announced(client.annotations, "session.subagents"),
    capabilities,
    includePolarisChildren: readsAsides(client),
  });

  const shown =
    reader.kind === "user"
      ? items
      : Stream.unwrap(
          Effect.map(sweepFeeds, ({ confinedHostItem, feedVisibility }) => {
            const visibility = feedVisibility(reader);

            return Stream.filterMapEffect(items, (item) =>
              Effect.map(models, (model) => {
                const kept = confinedHostItem(item, visibility(model));

                return kept === null ? Result.failVoid : Result.succeed(kept);
              })
            );
          })
        );

  return compat === null ? shown : Stream.map(shown, compat);
};

const SubscribeHostHandler = DaemonRpcs.toLayerHandler(
  "subscribeHost",
  Effect.gen(function* () {
    const engine = yield* Engine;
    const store = yield* EventStore;

    return ({ afterSequence }, { client }) => hostFeed(engine, client, store.model, afterSequence);
  })
);

/**
 * Asides are private to the session's owner: only the user's own Clients (user and device
 * access) are sent them. An Extension, a Teammate or an agent gets none, whatever it announced.
 */
export const readsAsides = (client: Rpc.ServerClient): boolean =>
  pairingOf(client) === null &&
  teammateOf(client) === null &&
  connectionActorOf(client).kind === "user";

/**
 * The Host stream's capabilities for `client`. Schedules are the user's (ADR 0145): anyone else
 * asks `schedules.list`, which shows only the Schedules it may see.
 */
export const hostFeedCapabilities = (client: Rpc.ServerClient): ReadonlyArray<Capability> => {
  const capabilities = announcedAll(client.annotations);

  return readsAsides(client)
    ? capabilities
    : capabilities.filter((c) => c !== SCHEDULES_CAPABILITY);
};

/** What `client` announced, less what it may not be sent (`readsAsides`). */
const feedCapabilities = (client: Rpc.ServerClient): ReadonlyArray<Capability> => {
  const capabilities = announcedAll(client.annotations);

  return readsAsides(client) ? capabilities : capabilities.filter((c) => c !== "session.asides");
};

/** `subscribeSession` as `client` is served it: by what it announced and who it is. */
export const sessionFeed = (
  engine: Pick<Engine["Service"], "subscribeSession">,
  client: Rpc.ServerClient,
  { sessionId, afterSequence, turnLimit }: typeof SubscribeSession.payloadSchema.Type,
  store: FeedStore
) => {
  const capabilities = feedCapabilities(client);
  const teammate = teammateOf(client) !== null;

  const compat = composeCompat(
    composeCompat(
      composeCompat(sessionItemsFor(capabilities), actorSessionItemsFor(capabilities)),
      planSessionItemsFor(capabilities)
    ),
    triggerSessionItemsFor(capabilities)
  );

  const items = engine.subscribeSession({
    sessionId,
    afterSequence,
    turnLimit,
    liveItems: announced(client.annotations, "session.live-items"),
    subagents: announced(client.annotations, "session.subagents"),
    capabilities,
    sharedAttention: teammate && capabilities.includes("shares.session-attention"),
    includePolarisChildren: readsAsides(client),
  });

  // Only a Teammate's feed is filtered; the filter loads with the first of them.
  const shown = !teammate
    ? items
    : Stream.unwrap(
        Effect.map(
          Effect.promise(() => import("../shares/feeds.ts")),
          (feeds) => feeds.teammateSessionFeed(items, { sessionId, store })
        )
      );

  const mapped = compat === null ? shown : Stream.map(shown, compat);

  return readerSees(client, sessionId, store.model, mapped);
};

/**
 * An agent reader's session feed while `sessionId` stays visible to it: refused before anything is
 * read when hidden, and failed as soon as a Round starts hiding it (V-421). A stream may only fail
 * `NotFound`, so a hidden session answers as one that doesn't exist.
 */
const readerSees = <A, E>(
  client: Rpc.ServerClient,
  sessionId: SessionId,
  models: FeedModels,
  items: Stream.Stream<A, E>
): Stream.Stream<A, E | NotFound> => {
  const reader = connectionActorOf(client);

  if (reader.kind === "user") return items;

  return Stream.unwrap(
    Effect.flatMap(sweepFeeds, ({ feedVisibility }) => {
      const visibility = feedVisibility(reader);

      const check = Effect.flatMap(models, (model) =>
        visibility(model).hidesSession(sessionId)
          ? Effect.fail(new NotFound({ what: "session", id: sessionId }))
          : Effect.void
      );

      return Effect.as(
        check,
        Stream.mapEffect(items, (item) => Effect.as(check, item))
      );
    })
  );
};

const SubscribeSessionHandler = DaemonRpcs.toLayerHandler(
  "subscribeSession",
  Effect.gen(function* () {
    const engine = yield* Engine;
    const store = yield* EventStore;

    return (payload, { client }) => sessionFeed(engine, client, payload, store);
  })
);

const TerminalCommandHandler = DaemonRpcs.toLayerHandler(
  "session.terminalCommand",
  Effect.gen(function* () {
    const engine = yield* Engine;

    return ({ sessionId }) =>
      Effect.gen(function* () {
        if (!(yield* engine.hasSession(sessionId))) {
          return yield* new NotFound({ what: "session", id: sessionId });
        }

        return yield* engine.terminalCommand(sessionId);
      });
  })
);

/** `session.turns` as `client` is served it: a session its pairing hides answers as missing (V-421). */
export const turnPage = (
  engine: Pick<Engine["Service"], "readTurnPage">,
  client: Rpc.ServerClient,
  { sessionId, beforeIndex, limit }: typeof ReadTurns.payloadSchema.Type,
  store: FeedStore
) =>
  Effect.gen(function* () {
    const reader = connectionActorOf(client);

    if (reader.kind !== "user") {
      const { feedVisibility } = yield* sweepFeeds;
      const visibility = feedVisibility(reader)(yield* store.model);

      if (visibility.hidesSession(sessionId))
        return yield* new NotFound({ what: "session", id: sessionId });
    }

    const capabilities = announcedAll(client.annotations);
    const compat = composeCompat(actorTurnPageFor(capabilities), triggerTurnPageFor(capabilities));

    const read = yield* engine.readTurnPage({
      sessionId,
      beforeIndex,
      limit,
      subagents: announced(client.annotations, "session.subagents"),
      polarisSubagents: readsAsides(client) && capabilities.includes("session.polaris-subagents"),
    });

    const page =
      teammateOf(client) === null
        ? read
        : yield* Effect.flatMap(
            Effect.promise(() => import("../shares/feeds.ts")),
            (feeds) => feeds.teammateTurnPage(read, { sessionId, store })
          );

    return compat === null ? page : compat(page);
  });

const ReadTurnsHandler = DaemonRpcs.toLayerHandler(
  "session.turns",
  Effect.gen(function* () {
    const engine = yield* Engine;
    const store = yield* EventStore;

    return (payload, { client }) => turnPage(engine, client, payload, store);
  })
);

const CheckoutStatusHandler = DaemonRpcs.toLayerHandler(
  "review.checkoutStatus",
  Effect.gen(function* () {
    const engine = yield* Engine;

    return ({ checkoutId }) => engine.checkoutStatus(checkoutId);
  })
);

const AutoArchiveHandler = DaemonRpcs.toLayerHandler(
  "sessions.autoArchive",
  Effect.gen(function* () {
    const engine = yield* Engine;

    return () => engine.autoArchiveSettings;
  })
);

const SetAutoArchiveHandler = DaemonRpcs.toLayerHandler(
  "sessions.setAutoArchive",
  Effect.gen(function* () {
    const engine = yield* Engine;

    return ({ settings }) => engine.setAutoArchiveSettings(settings);
  })
);

const IdleCompactionHandler = DaemonRpcs.toLayerHandler(
  "sessions.idleCompaction",
  Effect.gen(function* () {
    const engine = yield* Engine;

    return () => engine.idleCompactionSettings;
  })
);

const SetIdleCompactionHandler = DaemonRpcs.toLayerHandler(
  "sessions.setIdleCompaction",
  Effect.gen(function* () {
    const engine = yield* Engine;

    return ({ settings }) => engine.setIdleCompactionSettings(settings);
  })
);

const SuggestedRepliesHandler = DaemonRpcs.toLayerHandler(
  "sessions.suggestedReplies",
  Effect.gen(function* () {
    const engine = yield* Engine;

    return () => engine.suggestedReplies.resolved;
  })
);

const SetSuggestedRepliesHandler = DaemonRpcs.toLayerHandler(
  "sessions.setSuggestedReplies",
  Effect.gen(function* () {
    const engine = yield* Engine;

    return ({ settings }) => engine.suggestedReplies.set(settings);
  })
);

export const EngineRpcHandlers = Layer.mergeAll(
  SuggestedRepliesHandler,
  SetSuggestedRepliesHandler,
  AutoArchiveHandler,
  SetAutoArchiveHandler,
  IdleCompactionHandler,
  SetIdleCompactionHandler,
  DispatchHandler,
  ProvideSecretHandler,
  SubscribeHostHandler,
  SubscribeSessionHandler,
  TerminalCommandHandler,
  ReadTurnsHandler,
  CheckoutStatusHandler
);
