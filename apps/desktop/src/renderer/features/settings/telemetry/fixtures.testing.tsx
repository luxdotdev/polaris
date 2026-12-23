/** Fakes for Settings → Product telemetry tests: Hosts, a fake Daemon's answers, the store. */
import "../../../test/dom.testing.ts";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  PRODUCT_TELEMETRY_CAPABILITY,
  type ProductTelemetrySettings,
  TelemetryInstallationId,
  type TelemetryStatus,
} from "@polaris/protocol";
import { resolveConsent, type TelemetryChannel } from "@polaris/telemetry";
import { act, render } from "@testing-library/react";
import { TooltipProvider } from "@polaris/ui";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../../../shared/api.ts";
import type { TelemetryLastReportView } from "../../../../shared/telemetryContract.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import type { FakeBridge } from "../../../test/bridge.testing.ts";
import { polaris } from "../../bridge.ts";
import { connectSettings, settingsStore } from "../store.ts";

/** A synthetic Host; connected ones announce Product telemetry unless told otherwise. */
export const host = (
  key: string,
  label: string,
  state: HostView["status"]["state"] = "connected",
  capabilities: ReadonlyArray<string> = [PRODUCT_TELEMETRY_CAPABILITY]
): HostView => {
  const base = hostView(key, state);

  return {
    ...base,
    label,
    colour: "#8FB0E8",
    // SAFETY: test Hosts announce only real capability names.
    status: { ...base.status, capabilities: capabilities as HostView["status"]["capabilities"] },
  };
};

export const status = (over: Partial<TelemetryStatus> = {}): TelemetryStatus => ({
  state: "sending",
  reason: null,
  tiers: { usageMetrics: true, crashReports: true, cpuProfiles: false },
  lockedOff: false,
  lastReportHour: "2026-12-09T14:00:00.000Z",
  queuedReports: 0,
  ...over,
});

export const DNT = status({
  state: "off",
  reason: "do-not-track",
  lockedOff: true,
  tiers: { usageMetrics: false, crashReports: false, cpuProfiles: false },
  lastReportHour: null,
});

export const id = (hex: string) => TelemetryInstallationId.make(hex.repeat(32 / hex.length));

export const report = (hour = "2026-12-09T14:00:00.000Z"): TelemetryLastReportView => ({
  hour,
  sentAt: "2026-12-09T15:00:04.000Z",
  report: { hour, version: "0.15.0", channel: "stable", views: { orchestrate: 41 } },
});

export interface FakeHost {
  readonly status?: TelemetryStatus;
  readonly lastReport?: TelemetryLastReportView | null;
  readonly ids?: ReadonlyArray<string>;
  /** Every telemetry RPC answers this error, as the D2 stubs do. */
  readonly refuse?: { readonly code: string; readonly message: string };
}

/** A development build: this app's own telemetry is locked off, as it is under test. */
export const DEV_APP = status({
  state: "off",
  reason: "development-build",
  lockedOff: true,
  tiers: { usageMetrics: false, crashReports: false, cpuProfiles: false },
  lastReportHour: null,
});

/** Answers this app's own telemetry requests (process kind `client`) as main would. */
export const fakeApp = (fake: FakeBridge, app: FakeHost = { ids: [] }) => {
  const ids = {
    ids: (app.ids ?? []).map((hex) => ({
      processKind: "client" as const,
      installationId: id(hex),
      createdAt: "2026-12-01T00:00:00.000Z",
    })),
  };

  fake.answerOk("telemetry.client.status", app.status ?? status());
  fake.answerOk("telemetry.client.lastReport", app.lastReport ?? null);
  fake.answerOk("telemetry.client.installationIds", ids);
};

/** Answers the telemetry RPCs per Host, as a fake Daemon on each would; the app sends. */
export const fakeDaemons = (fake: FakeBridge, hosts: Readonly<Record<string, FakeHost>>) => {
  fakeApp(fake);
  const of = (hostKey: string) => hosts[hostKey] ?? {};

  const idsOf = (hostKey: string) => ({
    ids: (of(hostKey).ids ?? ["7c1e"]).map((hex) => ({
      processKind: "daemon" as const,
      installationId: id(hex),
      createdAt: "2026-12-01T00:00:00.000Z",
    })),
  });

  fake.answer("telemetry.status", ({ hostKey }) => {
    const h = of(hostKey);

    return h.refuse === undefined
      ? { ok: true, value: h.status ?? status() }
      : { ok: false, error: h.refuse };
  });
  fake.answer("telemetry.lastReport", ({ hostKey }) => {
    const h = of(hostKey);

    return h.refuse === undefined
      ? { ok: true, value: h.lastReport === undefined ? report() : h.lastReport }
      : { ok: false, error: h.refuse };
  });
  fake.answer("telemetry.installationIds", ({ hostKey }) =>
    of(hostKey).refuse === undefined
      ? { ok: true, value: idsOf(hostKey) }
      : { ok: false, error: of(hostKey).refuse ?? { code: "", message: "" } }
  );
};

/**
 * Daemons that keep their `productTelemetry` Host Setting and report status from it, as the
 * real resolver does; returns each Host's setting as it now stands.
 */
export const liveDaemons = (
  fake: FakeBridge,
  settings: Record<string, ProductTelemetrySettings>,
  channel: TelemetryChannel = "stable"
) => {
  fakeDaemons(fake, {});
  const valueOf = (hostKey: string) => settings[hostKey] ?? DEFAULT_PRODUCT_TELEMETRY_SETTINGS;

  fake.answer("telemetry.hostSetting", ({ hostKey }) => ({ ok: true, value: valueOf(hostKey) }));
  fake.answer("telemetry.setHostSetting", ({ hostKey, value }) => {
    settings[hostKey] = value;

    return { ok: true, value: null };
  });
  fake.answer("telemetry.status", ({ hostKey }) => {
    const resolved = resolveConsent(valueOf(hostKey), {}, { channel, isDevelopment: false });

    return {
      ok: true,
      value: status({
        state: resolved.state,
        reason: resolved.reason,
        tiers: resolved.tiers,
        lockedOff: resolved.lockedOff,
      }),
    };
  });

  return settings;
};

/** The settings store as main would leave it, with saves going to the fake bridge. */
export const useChoice = (fake: FakeBridge, over: Partial<ProductTelemetrySettings> = {}) => {
  fake.refuse("settings.get", { code: "Test", message: "store is set by the test" });
  connectSettings(polaris());
  settingsStore.setState({
    version: "0.15.0",
    productTelemetry: { ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS, ...over },
  });
};

/** Puts back what `useChoice` set. */
export const resetChoice = () =>
  settingsStore.setState({ version: "", productTelemetry: DEFAULT_PRODUCT_TELEMETRY_SETTINGS });

export const mountWith = async (hosts: ReadonlyArray<HostView>, children: ReactNode) => {
  const store = createStore<AppState>(() => ({ ...initialState, hosts: [...hosts] }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });

  const view = render(
    <AppProvider
      value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
    >
      <TooltipProvider>{children}</TooltipProvider>
    </AppProvider>
  );

  await act(async () => undefined);

  return { ...view, store, navigation };
};
