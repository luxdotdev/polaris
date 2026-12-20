/**
 * Settings → Devices' data: each Host's Relay route and Linked Devices, asked when the page
 * opens and after each change it makes; a Host with presence also pushes its devices live.
 */
import { type ActionSnapshot, createActionStore, createLatest } from "@polaris/view-state";
import { Option } from "effect";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { HostView, IpcError } from "../../../shared/api.ts";
import type { LinkedDeviceView } from "../../../shared/linkedDevicesContract.ts";
import { polaris } from "../bridge.ts";
import { showFailure, showRefusal } from "../session/dispatch.ts";
import { userAccess } from "../userAccess/store.ts";
import {
  actsOn,
  CAPABILITY,
  type DeviceSummary,
  enrolsOf,
  hostAccessOf,
  type HostAnswer,
  hostRelayOf,
  names,
  PRESENCE_CAPABILITY,
  type UnlinkReach,
} from "./model.ts";

/** Asks one connected Host for its route and devices, on the connection it is on now. */
const askHost = async (host: HostView): Promise<HostAnswer> => {
  const { epoch } = host.status;

  const [route, devices] = await Promise.all([
    polaris().request("relayRoute.status", { hostKey: host.key }),
    polaris().request("devices.list", { hostKey: host.key }),
  ]);

  if (!route.ok) return { epoch, answer: { kind: "failed", message: route.error.message } };

  if (!devices.ok) return { epoch, answer: { kind: "failed", message: devices.error.message } };

  return { epoch, answer: { kind: "ready", route: route.value, devices: devices.value } };
};

const asked = (host: HostView) =>
  host.status.state === "connected" && host.status.capabilities.includes(CAPABILITY);

/** One Host's devices from `devices.watch`, with the connection its feed ran on. */
interface Watched {
  readonly epoch: number;
  readonly devices: ReadonlyArray<LinkedDeviceView>;
}

/** Each Host's devices from `devices.watch`, while its feed runs, by host key. */
const useWatched = (hosts: ReadonlyArray<HostView>, roster: string) => {
  const [watched, setWatched] = useState<ReadonlyMap<string, Watched>>(() => new Map());

  const latest = useRef(hosts);
  latest.current = hosts;

  useEffect(() => {
    const live = latest.current.filter(
      (h) => h.status.state === "connected" && h.status.capabilities.includes(PRESENCE_CAPABILITY)
    );

    const set = (hostKey: string, entry: Watched | null) =>
      setWatched((current) => {
        const next = new Map(current);

        if (entry === null) next.delete(hostKey);
        else next.set(hostKey, entry);

        return next;
      });

    const stops = live.map(({ key: hostKey, status: { epoch } }) =>
      polaris().subscribe(
        "devices.watch",
        { hostKey },
        {
          items: (items) => {
            const last = items.at(-1);

            if (last !== undefined) set(hostKey, { epoch, devices: last });
          },
          end: () => set(hostKey, null),
        }
      )
    );

    // A roster change drops what the old feeds said: a reconnect shows its own list.
    return () => {
      stops.forEach((stop) => stop());
      setWatched(new Map());
    };
  }, [roster]);

  return watched;
};

/** A device's Unlink or Retry, from its press until the list it changed is back. */
const useDeviceActions = () => {
  const [store] = useState(() =>
    createActionStore<null, IpcError>({
      defect: (cause) => ({ code: "Unknown", message: String(cause) }),
    })
  );

  // The store dies with the page; a reply after it is dropped.
  useEffect(() => () => store.clear(), [store]);

  return store;
};

export const useDevices = (hosts: ReadonlyArray<HostView>) => {
  const [answers, setAnswers] = useState<ReadonlyMap<string, HostAnswer>>(() => new Map());
  const [latest] = useState(() => createLatest<string>());
  const actions = useDeviceActions();
  const current = useRef(hosts);
  current.current = hosts;

  // Hosts change identity on every feed item; ask again only when who is connected changes.
  const roster = hosts
    .map((h) => `${h.key}:${h.label}:${h.status.state}:${h.status.epoch}`)
    .join("|");

  const watched = useWatched(hosts, roster);

  /** Asks every connected Host again; each Host's line changes as its own answer lands. */
  const reload = useCallback(
    () =>
      Promise.all(
        current.current.filter(asked).map(async (host) => {
          const answer = await latest.run(host.key, () => askHost(host));

          if (Option.isSome(answer))
            setAnswers((before) => new Map(before).set(host.key, answer.value));
        })
      ).then(() => undefined),
    [latest]
  );

  useEffect(() => {
    void reload();
  }, [roster, reload]);

  useEffect(() => () => latest.clear(), [latest]);

  const relays = useMemo(
    () =>
      hosts.map((host) => {
        const relay = hostRelayOf(host, answers.get(host.key));
        const live = watched.get(relay.key);

        // Only a feed on the connection the roster has now speaks for the host.
        return relay.kind === "ready" && live !== undefined && live.epoch === host.status.epoch
          ? { ...relay, devices: live.devices }
          : relay;
      }),
    [hosts, answers, watched]
  );

  /** Runs `requests` once per device, toasts each refusal, and stays pending until the list is back. */
  const act = (
    key: string,
    title: string,
    requests: () => Promise<
      ReadonlyArray<{ readonly ok: boolean; readonly error?: IpcError; readonly title?: string }>
    >
  ) =>
    void actions.run(key, async () => {
      const results = await requests();
      let refused: IpcError | null = null;

      for (const result of results)
        if (!result.ok && result.error !== undefined) {
          showRefusal(result.title ?? title, result.error);
          refused = result.error;
        }

      await reload();

      return refused === null ? { ok: true, value: null } : { ok: false, error: refused };
    });

  const labelOf = (key: string) => current.current.find((h) => h.key === key)?.label ?? key;

  /** Whether a browser's Unlink may go to `hostKey` now: access may have changed since it was confirmed. */
  const mayUnlink = (device: DeviceSummary, hostKey: string) => {
    if (device.kind === "app") return true;
    const host = current.current.find((h) => h.key === hostKey);

    if (host?.status.state !== "connected") return false;
    const enrols = enrolsOf(host.status.capabilities);

    return actsOn(hostAccessOf(enrols, userAccess.getState()[hostKey]));
  };

  /**
   * Unlinks the device on each Host the confirmation named; each refusal toasts with its Host,
   * and a Host this app can't see is named as one it may still be linked on (V-340).
   */
  const unlink = (device: DeviceSummary, reach: UnlinkReach) =>
    act(`unlink:${device.noiseKey}`, `Couldn't unlink ${device.name}`, async () => {
      const results = await Promise.all(
        reach.targets.flatMap(({ hostKey, id }) => {
          if (!mayUnlink(device, hostKey)) return [];

          return polaris()
            .request("devices.unlink", { hostKey, id })
            .then((result) => ({
              ...result,
              title: `Couldn't unlink ${device.name} on ${labelOf(hostKey)}`,
            }));
        })
      );

      if (reach.unseen.length > 0)
        showFailure(
          `${device.name} may still be linked on ${names(reach.unseen)}`,
          "Not connected to this app. Unlink it again once connected."
        );

      return results;
    });

  /** "Retry": shares the device with each Host it didn't reach. */
  const share = (device: DeviceSummary) =>
    act(`share:${device.noiseKey}`, `Couldn't share ${device.name}`, () =>
      Promise.all(
        device.notShared.map(({ key }) =>
          polaris().request("devices.share", {
            hostKey: key,
            name: device.name,
            relayAddress: device.relayAddress,
            noiseKey: device.noiseKey,
          })
        )
      )
    );

  return { relays, reload, unlink, share, actions };
};

/** "Unlinking…" or "Sharing…" while either is out for `device`; null otherwise. */
export const useDeviceBusy = (
  actions: ReturnType<typeof useDevices>["actions"],
  device: DeviceSummary
): string | null => {
  const pending = (s: ActionSnapshot<null, IpcError>) => s.value === "pending";

  return useSyncExternalStore(actions.subscribe, () => {
    if (pending(actions.get(`unlink:${device.noiseKey}`))) return "Unlinking…";

    return pending(actions.get(`share:${device.noiseKey}`)) ? "Sharing…" : null;
  });
};
