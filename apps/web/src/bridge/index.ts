/**
 * The Web App's Relay implementation of `PolarisApi` (ENG-1705): manages one Noise-encrypted
 * RelayHostConnection per bound Host, forwards Daemon RPCs and resumable feeds over
 * `@polaris/client/relay`, and implements Client Settings locally in the browser.
 */
import type { ReconnectPolicy } from "@polaris/client/connection";
import {
  type ClientCapabilities,
  type HostView,
  type PolarisApi,
  WEB_CLIENT_CAPABILITIES,
} from "../../../desktop/src/shared/api.ts";
import type { WebHostDescriptor, WebHostSource, WebRelayCredentials } from "./credentials.ts";
import { createRelayDeveloperModes } from "./developerModes.ts";
import { createFeedSubscriber } from "./feeds.ts";
import {
  openRelayHostConnection,
  type RelayHostConnection,
  RelaySocketPool,
  WEB_CLIENT_VERSION,
} from "./hostConnection.ts";
import { createBrowserLocalState } from "./localState.ts";
import { browserPlatform } from "./platform.ts";
import { createRequestHandler } from "./requests.ts";

export {
  createHostSource,
  type MutableHostSource,
  type WebHostDescriptor,
  type WebHostSource,
  type WebRelayCredentials,
} from "./credentials.ts";

export interface RelayBridgeOptions {
  readonly credentials: WebRelayCredentials;
  readonly hosts: WebHostSource;
  readonly storage?: Storage | null;
  readonly capabilities?: Partial<ClientCapabilities>;
  readonly policy?: Partial<ReconnectPolicy>;
  readonly pingIntervalMs?: number;
  readonly version?: string;
  readonly welcomeSeen?: boolean;
  /** The browser's OS; read from `navigator` when absent. */
  readonly platform?: string;
}

export interface WebRelayBridge extends PolarisApi {
  readonly hostViews: () => ReadonlyArray<HostView>;
  readonly close: () => Promise<void>;
}

const sameHostTransport = (a: WebHostDescriptor, b: WebHostDescriptor) =>
  a.hostId === b.hostId &&
  a.protocolVersion === b.protocolVersion &&
  a.label === b.label &&
  a.relayUrl === b.relayUrl &&
  a.hostAddress === b.hostAddress &&
  a.hostNoiseKey === b.hostNoiseKey;

export const createRelayBridge = (options: RelayBridgeOptions): WebRelayBridge => {
  const version = options.version ?? WEB_CLIENT_VERSION;
  const pool = new RelaySocketPool(options.credentials.createSocket);

  const local = createBrowserLocalState({
    version,
    storage: options.storage,
    welcomeSeen: options.welcomeSeen,
  });

  const connections = new Map<
    string,
    { connection: RelayHostConnection; unsub: () => void; unwatch: () => void }
  >();

  const hostListeners = new Set<(views: ReadonlyArray<HostView>) => void>();
  const devModes = createRelayDeveloperModes(local.emit);

  const hostViews = (): ReadonlyArray<HostView> =>
    [...connections.values()].map((entry) => entry.connection.view());

  const emitHosts = () => {
    const snapshot = hostViews();

    for (const listener of hostListeners) listener(snapshot);
  };

  const syncHosts = (next: ReadonlyArray<WebHostDescriptor>) => {
    const nextByKey = new Map(next.map((h) => [h.key, h]));

    for (const [key, entry] of Array.from(connections.entries())) {
      const target = nextByKey.get(key);

      if (target === undefined || !sameHostTransport(entry.connection.descriptor, target)) {
        entry.unsub();
        entry.unwatch();
        connections.delete(key);
        void entry.connection.close();
      }
    }

    for (const descriptor of next) {
      if (connections.has(descriptor.key)) continue;

      const connection = openRelayHostConnection({
        descriptor,
        credentials: options.credentials,
        pool,
        policy: options.policy,
        pingIntervalMs: options.pingIntervalMs,
        version,
      });

      const unsub = connection.subscribeStatus(() => emitHosts());
      const unwatch = devModes.watch(descriptor.key, connection);

      connections.set(descriptor.key, { connection, unsub, unwatch });
    }

    emitHosts();
  };

  syncHosts(options.hosts.hosts());
  const stopHostSource = options.hosts.subscribe(syncHosts);

  const lookup = (hostKey: string) => connections.get(hostKey)?.connection;

  const request = createRequestHandler({
    lookup,
    local,
    developerModes: devModes.all,
    version,
  });

  const subscribe = createFeedSubscriber({
    lookup,
    subscribeHosts: (listener) => {
      hostListeners.add(listener);
      queueMicrotask(() => {
        if (hostListeners.has(listener)) listener(hostViews());
      });

      return () => {
        hostListeners.delete(listener);
      };
    },
  });

  return {
    capabilities: { ...WEB_CLIENT_CAPABILITIES, ...options.capabilities },
    platform:
      options.platform ?? browserPlatform(typeof navigator === "undefined" ? undefined : navigator),
    request,
    subscribe,
    onAppEvent: local.onAppEvent,
    hostViews,
    close: async () => {
      stopHostSource();
      hostListeners.clear();

      const closing = [...connections.values()].map((entry) => {
        entry.unsub();
        entry.unwatch();

        return entry.connection.close();
      });

      connections.clear();
      await Promise.allSettled(closing);
      pool.close();
    },
  };
};
