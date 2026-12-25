/**
 * The device's linked Hosts as React state: on start it reads the Keychain and connects
 * every linked Host through the Polaris Relay; `link` links this iPhone with a link
 * string and adds the Hosts it names. Sits inside the HostsProvider.
 */
import {
  checkLinkedHosts,
  type DeviceKeys,
  deviceKeys,
  linkedHosts,
  type LinkedHost,
  linkDevice,
  makeRelayDevice,
  type RelayDevice,
  readLink,
} from "@polaris/client/relay";
import { Effect } from "effect";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { homeCache } from "../home/cache/index.ts";
import { type HostRegistry, useHostRegistry } from "../runtime/hosts.tsx";
import {
  ensureSecrets,
  forgetLink,
  keepHosts,
  loadHosts,
  loadLink,
  markRevoked,
  saveLink,
  secretsForLinking,
} from "./store.ts";
import { createLinkedHosts, restoreLinked, type Unlinking, unlinkLinked } from "./linked.ts";
import { relayTransport } from "./transport.ts";

/** Shown to the Host in its Linked Devices; iOS gives apps no user-set device name. */
const DEVICE_NAME = "iPhone";

/** Every Host the link named, the linking one first; or the screen's copy for why not. */
export type LinkOutcome =
  | { readonly linked: true; readonly hosts: ReadonlyArray<LinkedHost> }
  | { readonly linked: false; readonly message: string };

export interface Relay {
  /** False until the Keychain was read. */
  readonly loaded: boolean;
  /** This device's relay identity and address; null before its first link. */
  readonly keys: DeviceKeys | null;
  readonly hosts: ReadonlyArray<LinkedHost>;
  /** The last Host's unlink is still forgetting the keys; refused, the Host comes back. */
  readonly forgetting: boolean;
  readonly routeOf: (hostId: string) => "relay" | null;
  readonly link: (text: string) => Promise<LinkOutcome>;
  /**
   * Revokes this device on every linked Host, then forgets them and its keys. Resolves
   * with the Hosts that didn't answer: they still trust the keys, which are kept for a retry.
   */
  readonly unlink: () => Promise<ReadonlyArray<LinkedHost>>;
  /**
   * Revokes this device on one linked Host and forgets it; the others stay linked. Resolves
   * with that Host when it didn't answer (it still trusts the keys), else empty.
   */
  readonly unlinkHost: (hostId: string) => Promise<ReadonlyArray<LinkedHost>>;
  /** This device on the relay, made (and its keys kept) on first use: what a Teammate dials with. */
  readonly device: () => Promise<RelayDevice>;
}

const RelayContext = createContext<Relay | null>(null);

const connectAll = (
  registry: HostRegistry,
  device: RelayDevice,
  hosts: ReadonlyArray<LinkedHost>
) => {
  for (const host of hosts)
    registry.addHost(host.hostId, host.hostName, relayTransport(device, host));
};

export const RelayProvider = ({ children }: { readonly children: ReactNode }) => {
  const registry = useHostRegistry();
  const registryRef = useRef(registry);
  const device = useRef<RelayDevice | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [keys, setKeys] = useState<DeviceKeys | null>(null);

  const [linked] = useState(() =>
    createLinkedHosts<LinkedHost>({
      keep: keepHosts,
      forget: forgetLink,
      mark: markRevoked,
      dropped: (hostIds) => void homeCache?.forget(hostIds),
    })
  );

  const hosts = useSyncExternalStore(linked.subscribe, linked.current);
  const forgetting = useSyncExternalStore(linked.subscribe, linked.forgetting);

  registryRef.current = registry;

  useEffect(() => {
    let stopped = false;

    void (async () => {
      const { secrets, hosts: stored, revoked } = await loadLink();

      if (stopped) return;
      await restoreLinked(linked, stored, revoked);
      // Finishing an unlink from every Host forgot the keys too.
      const forgotten = stored.length > 0 && linked.current().length === 0;

      if (secrets !== null && !forgotten) {
        const opened = await deviceKeys(secrets);

        if (stopped) return;
        device.current = makeRelayDevice(opened);
        setKeys(opened);
        connectAll(registryRef.current, device.current, linked.current());
      }

      if (stopped) return;
      setLoaded(true);
      // What an unlink or a forget cut short left behind.
      void homeCache?.sweep(linked.current().map(({ hostId }) => hostId));
    })();

    return () => {
      stopped = true;
      device.current?.close();
      device.current = null;
    };
  }, [linked]);

  const link = useCallback(
    async (text: string): Promise<LinkOutcome> => {
      const secrets = await secretsForLinking();
      const linkKeys = await deviceKeys(secrets);
      const known = await loadHosts();

      // Checked before dialing, so a refused link's one-time secret stays unused.
      const outcome = await Effect.runPromise(
        Effect.flatMap(readLink(text), (envelope) =>
          Effect.andThen(checkLinkedHosts(known, linkedHosts(envelope)), () =>
            linkDevice(envelope, linkKeys, DEVICE_NAME)
          )
        ).pipe(
          Effect.map((hosts): LinkOutcome => ({ linked: true, hosts })),
          Effect.catchTag("LinkFailed", (failure) =>
            Effect.succeed<LinkOutcome>({ linked: false, message: failure.message })
          )
        )
      );

      if (!outcome.linked) return outcome;
      const before = new Set(linked.current().map(({ hostId }) => hostId));

      // Before the link clears its revoked mark: it never starts from what an earlier one left.
      await homeCache?.forget(
        outcome.hosts.flatMap(({ hostId }) => (before.has(hostId) ? [] : [hostId]))
      );
      await linked.add(outcome.hosts, async () => {
        await saveLink(secrets, outcome.hosts);
      });
      device.current ??= makeRelayDevice(linkKeys);
      setKeys(linkKeys);
      // The other Hosts answer once the Desktop App shared this device to them.
      // One unlinked again while this was saving stays unlinked.
      const still = new Set(linked.current().map(({ hostId }) => hostId));

      connectAll(
        registryRef.current,
        device.current,
        outcome.hosts.filter(({ hostId }) => still.has(hostId))
      );

      return outcome;
    },
    [linked]
  );

  // Reads the list as it is when each unlink settles, so overlapping unlinks never undo each other.
  const unlinkSome = useCallback(
    async (targets: ReadonlySet<string>) => {
      const connections = registryRef.current.hosts.filter((h) => targets.has(h.hostId));

      const disconnect = ({ revoked, none }: Omit<Unlinking<LinkedHost>, "stillTrusting">) => {
        // Only these connections: a Host linked again meanwhile has a new one.
        for (const host of connections)
          if (revoked.has(host.hostId) && registryRef.current.hosts.includes(host))
            registryRef.current.removeHost(host.hostId);

        if (!none) return;
        device.current?.close();
        device.current = null;
        setKeys(null);
      };

      const unlinked = await unlinkLinked(linked, connections, targets, undefined, disconnect);

      disconnect(unlinked);

      return unlinked.stillTrusting;
    },
    [linked]
  );

  const unlink = useCallback(
    () => unlinkSome(new Set(linked.current().map((host) => host.hostId))),
    [linked, unlinkSome]
  );

  const unlinkHost = useCallback((hostId: string) => unlinkSome(new Set([hostId])), [unlinkSome]);

  const sharingDevice = useCallback(async () => {
    if (device.current !== null) return device.current;
    const opened = await deviceKeys(await ensureSecrets());
    device.current ??= makeRelayDevice(opened);
    setKeys(opened);

    return device.current;
  }, []);

  const value = useMemo<Relay>(
    () => ({
      loaded,
      keys,
      hosts,
      forgetting,
      routeOf: (hostId) => (hosts.some((host) => host.hostId === hostId) ? "relay" : null),
      link,
      unlink,
      unlinkHost,
      device: sharingDevice,
    }),
    [loaded, keys, hosts, forgetting, link, unlink, unlinkHost, sharingDevice]
  );

  return <RelayContext.Provider value={value}>{children}</RelayContext.Provider>;
};

export const useRelay = (): Relay => {
  const relay = useContext(RelayContext);

  if (relay === null) throw new Error("useRelay needs a RelayProvider above it");

  return relay;
};
