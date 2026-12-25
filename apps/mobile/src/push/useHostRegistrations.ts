/**
 * Keeps one registration of this device (push, or the Live Activity) on every linked Host: sent
 * as its connection comes live, and again when what it says changes, the push key included.
 */
import type { RelayAddress } from "@polaris/protocol/relay";
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import type { HostConnection } from "../runtime/hostConnection.ts";
import type { PushKeys } from "./pushKeys.ts";
import { createRegistrar } from "./registrar.ts";

/** A Host linked over the relay: where its registration's ticket points. */
export interface PushLinkedHost {
  readonly hostId: string;
  readonly hostAddress: RelayAddress;
}

type RegisteringHost = Pick<HostConnection, "hostId" | "live" | "run" | "subscribe">;

/** What a registration says; the same object while nothing in it changed. */
export interface DeviceRegistration {
  readonly pushKey: string;
  /** Its other values, as one string that changes with any of them. */
  readonly as: string;
  readonly send: (host: RegisteringHost, hostAddress: RelayAddress) => Promise<void>;
}

/** Sends nothing while `device` is null. */
export const useHostRegistrations = (
  hosts: ReadonlyArray<RegisteringHost>,
  linked: ReadonlyArray<PushLinkedHost>,
  device: DeviceRegistration | null,
  keys: Pick<PushKeys, "lend">
) => {
  const [registrar] = useState(createRegistrar);

  useEffect(() => {
    if (device === null) return;

    const register = async (host: RegisteringHost, hostAddress: RelayAddress) => {
      if (!(await keys.lend(hostAddress, device.pushKey)))
        throw new Error("The push key was replaced, or the Host was unlinked");
      await device.send(host, hostAddress);
    };

    const sync = () => {
      for (const { hostId, hostAddress } of linked) {
        const host = hosts.find((h) => h.hostId === hostId);
        const live = host?.live() ?? null;

        if (host === undefined || live === null) continue;
        registrar.want({
          hostId,
          connection: live.client,
          as: `${device.pushKey}:${device.as}`,
          send: () => register(host, hostAddress),
        });
      }
    };

    sync();
    const unsubscribes = hosts.map((host) => host.subscribe(sync));

    // One a Host didn't take is sent again when the app comes back to the front.
    const foreground = AppState.addEventListener("change", (state) => {
      if (state === "active") sync();
    });

    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe();
      foreground.remove();
    };
  }, [hosts, linked, device, keys, registrar]);
};
