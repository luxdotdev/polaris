/**
 * Every Relay Host's Developer Mode (ENG-709, ENG-1705): one `developerMode.watch` per live
 * connection, as main does for the Desktop App, kept for `developerMode.hosts` and sent as AppEvents.
 */
import { DEVELOPER_MODE_CAPABILITY, type DeveloperMode } from "@polaris/protocol";
import { Effect, Fiber, Queue, Stream } from "effect";
import type { AppEvent, Plain } from "../../../desktop/src/shared/api.ts";
import type { LiveRelayHost, RelayHostConnection } from "./hostConnection.ts";

export interface RelayDeveloperModes {
  readonly all: () => Readonly<Record<string, Plain<DeveloperMode>>>;
  /** Follows the Host's connection until the returned stop runs. */
  readonly watch: (hostKey: string, connection: RelayHostConnection) => () => void;
}

const plainMode = (mode: DeveloperMode): Plain<DeveloperMode> => {
  const plain = {
    stored: mode.stored,
    leases: mode.leases,
    fromSource: mode.fromSource,
    effective: mode.effective,
    polarisWorkspaceId: mode.polarisWorkspaceId,
    polarisWorkspaceSource: mode.polarisWorkspaceSource,
  };

  return mode.polarisWorkspaceSetting === undefined
    ? plain
    : { ...plain, polarisWorkspaceSetting: mode.polarisWorkspaceSetting };
};

/** The connection's live session on every status change, once per new one. */
const liveSessions = (connection: RelayHostConnection): Stream.Stream<LiveRelayHost | null> =>
  Stream.callback<LiveRelayHost | null>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const push = () => {
          Queue.offerUnsafe(queue, connection.live());
        };

        push();

        return connection.subscribeStatus(push);
      }),
      (unsubscribe) => Effect.sync(unsubscribe)
    )
  ).pipe(Stream.changesWith((a, b) => a === b));

export const createRelayDeveloperModes = (emit: (event: AppEvent) => void): RelayDeveloperModes => {
  const modes = new Map<string, Plain<DeveloperMode>>();

  const set = (hostKey: string, mode: DeveloperMode | null) =>
    Effect.sync(() => {
      if (mode === null && !modes.has(hostKey)) return;
      const plain = mode === null ? null : plainMode(mode);

      if (plain === null) modes.delete(hostKey);
      else modes.set(hostKey, plain);

      emit({ kind: "developer-mode", hostKey, mode: plain });
    });

  const follow = (hostKey: string, live: LiveRelayHost | null) =>
    live === null || !live.capabilities.includes(DEVELOPER_MODE_CAPABILITY)
      ? Stream.fromEffectDrain(set(hostKey, null))
      : Stream.fromEffectDrain(
          live.client["developerMode.watch"]({}).pipe(
            Stream.runForEach((mode) => set(hostKey, mode)),
            Effect.ignore,
            Effect.andThen(set(hostKey, null))
          )
        );

  return {
    all: () => Object.fromEntries(modes),
    watch: (hostKey, connection) => {
      const fiber = Effect.runFork(
        liveSessions(connection).pipe(
          Stream.switchMap((live) => follow(hostKey, live)),
          Stream.runDrain,
          Effect.ensuring(set(hostKey, null))
        )
      );

      return () => {
        Effect.runFork(Fiber.interrupt(fiber));
      };
    },
  };
};
