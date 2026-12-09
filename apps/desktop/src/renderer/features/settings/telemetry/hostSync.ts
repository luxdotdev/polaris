/**
 * Pushes the user's Product telemetry choice to every Host (ADR 0142): the Daemon's
 * `productTelemetry` Host Setting is the source of truth there, written on connect and whenever
 * the choice changes, as Developer Mode is. An offline Host gets it on its next connection.
 */
import { PRODUCT_TELEMETRY_CAPABILITY, ProductTelemetrySettings } from "@polaris/protocol";
import { Option, Schema } from "effect";
import { useEffect } from "react";
import { useApp } from "../../../shell/hooks.ts";
import { polaris } from "../../bridge.ts";
import { useSettings } from "../store.ts";

const decode = Schema.decodeUnknownOption(ProductTelemetrySettings);

const same = (a: ProductTelemetrySettings, b: ProductTelemetrySettings) =>
  a.usageMetrics === b.usageMetrics &&
  a.crashReports === b.crashReports &&
  a.cpuProfiles === b.cpuProfiles &&
  a.explicit === b.explicit &&
  a.noticeDismissedAt === b.noticeDismissedAt;

/** Reads the Host's setting and writes `wanted` when it differs; false when either failed. */
export const syncHostTelemetry = async (
  hostKey: string,
  wanted: ProductTelemetrySettings
): Promise<boolean> => {
  const current = await polaris().request("telemetry.hostSetting", { hostKey });

  if (current.ok) {
    const stored = decode(current.value);

    if (Option.isSome(stored) && same(stored.value, wanted)) return true;
  }

  const set = await polaris().request("telemetry.setHostSetting", { hostKey, value: wanted });

  return set.ok;
};

/** What was last pushed per Host and connection, so a re-render doesn't push again. */
const pushed = new Map<string, string>();

/** Test only: forget what was pushed. */
export const resetPushed = () => pushed.clear();

/** Mounted once in the app; idle unless the choice or the connected Hosts change. */
export const ProductTelemetryPublisher = () => {
  const hosts = useApp((s) => s.hosts);
  const wanted = useSettings((s) => s.productTelemetry);
  // Empty until main has answered: the choice before that is the built-in one, not the user's.
  const loaded = useSettings((s) => s.version !== "");

  useEffect(() => {
    if (!loaded) return;
    const value = JSON.stringify(wanted);

    for (const host of hosts) {
      if (host.status.state !== "connected") continue;

      if (!host.status.capabilities.includes(PRODUCT_TELEMETRY_CAPABILITY)) continue;
      const key = `${host.key}\u0000${host.status.epoch}`;

      if (pushed.get(key) === value) continue;
      pushed.set(key, value);
      // Tried again on the next change or connection.
      void syncHostTelemetry(host.key, wanted).then((ok) => ok || pushed.delete(key));
    }
  }, [hosts, wanted, loaded]);

  return null;
};
