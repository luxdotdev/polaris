import type { RelayAddress } from "@polaris/protocol/relay";
import { Context, Layer } from "effect";
import type { DeviceSession } from "./session.ts";

/** The Polaris Gateway's end of its Host link: where it dials from and the key it proves. */
export interface GatewayLink {
  readonly relayAddress: RelayAddress;
  readonly noiseKey: string;
}

/**
 * The Polaris Gateway as a relay peer while Remote Agents are on (ADR 0124,
 * `../remoteAgents/`): the route keeps its socket open for it even with the Relay route off.
 */
export class GatewayPeer extends Context.Service<
  GatewayPeer,
  {
    /** The link to list and admit; null while Remote Agents are off. */
    readonly current: () => GatewayLink | null;
    readonly set: (link: GatewayLink | null) => void;
    readonly serve: (session: DeviceSession) => void;
    /** Who serves the gateway's sessions; until set, they are ended. */
    readonly setServe: (serve: (session: DeviceSession) => void) => void;
    /** Calls `listener` whenever `current` changes; returns the unsubscribe. */
    readonly watch: (listener: () => void) => () => void;
  }
>()("polaris/daemon/linkedDevices/GatewayPeer") {
  static readonly layer = Layer.sync(GatewayPeer, () => {
    let current: GatewayLink | null = null;
    let serve = (session: DeviceSession) => session.end();
    const listeners = new Set<() => void>();

    return GatewayPeer.of({
      current: () => current,
      set: (link) => {
        current = link;
        listeners.forEach((listener) => listener());
      },
      serve: (session) => serve(session),
      setServe: (next) => {
        serve = next;
      },
      watch: (listener) => {
        listeners.add(listener);

        return () => listeners.delete(listener);
      },
    });
  });
}
