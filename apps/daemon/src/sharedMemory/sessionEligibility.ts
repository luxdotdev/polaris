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
import { canUseSharedMemory, SharedMemoryEligibility } from "./eligibility.ts";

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

      const enabled = Effect.try({
        try: () =>
          (enabledValue ??= hostSettings(path).get(SHARED_MEMORY_ENABLED_KEY).value === true),
        catch: disabled,
      });

      const forSession: SharedMemoryEligibility["Service"]["forSession"] = Effect.fnUntraced(
        function* (sessionId) {
          if (!(yield* enabled)) return yield* disabled();
          const isPrivate = yield* privacy.isPrivate(sessionId);
          const model = yield* store.model;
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
              pairedSweep:
                hostRecordsHeld(model.constellations, sessionId, "Shared Memory") !== null,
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
        }
      );

      return SharedMemoryEligibility.of({
        forSession,
        recordExposure: (sessionId) =>
          privacy.serialize(
            forSession(sessionId).pipe(Effect.andThen(privacy.recordExposure(sessionId)))
          ),
      });
    })
  );

export const sharedMemoryEligibilityLayer = sharedMemoryEligibilityLayerAt(hostSettingsPath);
