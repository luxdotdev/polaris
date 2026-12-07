import {
  SHARED_MEMORY_ENABLED_KEY,
  SharedMemoryError,
  Starter,
  type SessionId,
} from "@polaris/protocol";
import { Context, Effect, Layer } from "effect";
import { hostRecordsHeld } from "../constellation/sweeps/index.ts";
import { hostSettings, hostSettingsPath, subscribeSettings } from "../settings/index.ts";
import { EventStore } from "../store/EventStore.ts";
import { workingTurn, type ReadModel } from "../store/model.ts";
import {
  canUseSharedMemory,
  SharedMemoryEligibility,
  type MemoryAgentContext,
} from "./eligibility.ts";

/** The Share/Fork boundary owns both the live privacy query and the durable exposure commit. */
export class MemorySessionPrivacy extends Context.Service<
  MemorySessionPrivacy,
  {
    readonly serialize: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    readonly isPrivate: (sessionId: SessionId) => Effect.Effect<boolean, SharedMemoryError>;
    readonly recordExposure: SharedMemoryEligibility["Service"]["recordExposure"];
  }
>()("polaris/daemon/shared-memory/SessionPrivacy") {}

const disabled = () =>
  new SharedMemoryError({
    reason: "disabled",
    message: "The Shared Memory pilot is off",
    fix: "The user can enable it in Host Settings.",
  });

const ineligible = () =>
  new SharedMemoryError({
    reason: "ineligible",
    message: "This agent session is not eligible for Shared Memory",
    fix: "Use a private agent session on this host.",
  });

const hasTrustedStarter = (model: ReadModel, sessionId: SessionId) => {
  const pending = [sessionId];
  const seen = new Set<SessionId>();

  while (pending.length > 0) {
    const current = pending.pop()!;

    if (seen.has(current)) continue;
    seen.add(current);
    const session = model.sessions.get(current)?.session;

    if (session === undefined || session.worker?.role === "inspector") return false;

    if (session.worker != null && !model.constellations.has(session.worker.constellationId))
      return false;

    const starter = session.starter;

    if (Starter.isAnyOf(["RemoteAgent", "Extension"])(starter)) return false;

    if (Starter.isAnyOf(["AgentSession"])(starter)) pending.push(starter.sessionId);

    if (session.parentSessionId !== null) pending.push(session.parentSessionId);
  }

  return true;
};

const contextFor = Effect.fnUntraced(function* (
  model: ReadModel,
  sessionId: SessionId,
  isPrivate: boolean
) {
  const record = model.sessions.get(sessionId);

  if (
    record === undefined ||
    record.session.state === "archived" ||
    !model.workspaces.has(record.session.workspaceId)
  )
    return yield* ineligible();

  if (
    !canUseSharedMemory({
      enabled: true,
      private: isPrivate,
      local: hasTrustedStarter(model, sessionId),
      inspector: record.session.worker?.role === "inspector",
      pairedSweep: hostRecordsHeld(model.constellations, sessionId, "Shared Memory") !== null,
    })
  )
    return yield* ineligible();

  const turn = workingTurn(record);

  if (turn?.interruptRequestedAt != null) return yield* ineligible();

  return {
    sessionId,
    workspaceId: record.session.workspaceId,
    sourceTurn: turn === undefined ? null : { sessionId, turnId: turn.id },
  };
});

const sameSource = (expected: MemoryAgentContext, current: MemoryAgentContext) =>
  expected.sourceTurn !== null &&
  current.sourceTurn?.turnId === expected.sourceTurn.turnId &&
  current.workspaceId === expected.workspaceId;

export const sharedMemoryEligibilityLayerAt = (settingsPath: () => string) =>
  Layer.effect(
    SharedMemoryEligibility,
    Effect.gen(function* () {
      const store = yield* EventStore;
      const privacy = yield* MemorySessionPrivacy;

      const path = settingsPath();
      let enabledValue: boolean | undefined;

      yield* Effect.acquireRelease(
        Effect.sync(() =>
          subscribeSettings(path, (keys) => {
            if (keys.includes(SHARED_MEMORY_ENABLED_KEY)) enabledValue = undefined;
          })
        ),
        (unsubscribe) => Effect.sync(unsubscribe)
      );

      const isEnabled = () =>
        (enabledValue ??= hostSettings(path).get(SHARED_MEMORY_ENABLED_KEY).value === true);

      const enabled = Effect.try({ try: isEnabled, catch: disabled });

      const admission = Effect.fnUntraced(function* (sessionId: SessionId) {
        if (!(yield* enabled)) return yield* disabled();
        const isPrivate = yield* privacy.isPrivate(sessionId);
        const model = yield* store.model;
        const context = yield* contextFor(model, sessionId, isPrivate);

        return { model, context };
      });

      return SharedMemoryEligibility.of({
        forSession: (sessionId) => admission(sessionId).pipe(Effect.map(({ context }) => context)),
        forMutation: (expected, since, verifyCaller) => (write) =>
          privacy.serialize(
            Effect.gen(function* () {
              const { model, context } = yield* admission(expected.sessionId);

              if (!sameSource(expected, context)) return yield* ineligible();

              const boundaries = yield* store
                .readEvents({
                  after: since,
                  upTo: model.sequence,
                  sessionId: context.sessionId,
                  eventTypes: ["InterruptRequested", "TurnEnded", "TurnStarted"],
                })
                .pipe(Effect.mapError(ineligible));

              if (boundaries.length !== 0) return yield* ineligible();

              // EventStore also holds this privacy lock from decision through publication.
              return yield* write(() => {
                if (!isEnabled()) throw disabled();
                verifyCaller(model);
              });
            })
          ),
        recordExposure: (sessionId) =>
          privacy.serialize(
            admission(sessionId).pipe(Effect.andThen(privacy.recordExposure(sessionId)))
          ),
      });
    })
  );

const liveSessionPrivacy = Layer.effect(
  MemorySessionPrivacy,
  Effect.map(EventStore, ({ memoryPrivacy }) => ({
    serialize: memoryPrivacy.serialize,
    isPrivate: (sessionId: SessionId) =>
      Effect.map(memoryPrivacy.isShared(sessionId), (shared) => !shared),
    recordExposure: memoryPrivacy.recordExposure,
  }))
);

export const liveSharedMemoryEligibility = sharedMemoryEligibilityLayerAt(hostSettingsPath).pipe(
  Layer.provide(liveSessionPrivacy)
);
