/**
 * Web App access in the real host page (`#web-app/host`, ENG-1704): HostPage on fixtures, its
 * Remote access card beside the Daemon card in the two-column grid. Nothing reaches a host.
 */
import { RelayRouteStatus } from "@polaris/protocol";
import { Toaster, TooltipProvider } from "@polaris/ui";
import { Schema } from "effect";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand/vanilla";
import type { PolarisAccountsView } from "../../../../../shared/accountsContract.ts";
import type { HostView, MachineView, PolarisApi } from "../../../../../shared/api.ts";
import type { WebAppAccessView } from "../../../../../shared/webAppAccessContract.ts";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { createNavigation } from "../../../../routes/navigation.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../../store/store.ts";
import { standInBridge } from "../../../bridge.ts";
import { setUserAccess } from "../../../userAccess/store.ts";
import { HostPage } from "../../../machines/page/HostPage.tsx";

const NOW = Date.parse("2026-12-16T09:45:00.000Z");

const ACCOUNTS: PolarisAccountsView = {
  storageAvailable: true,
  accounts: [
    {
      id: "a1",
      server: "https://auth.polaris.lux.dev",
      serverLabel: "Polaris Cloud",
      isPolarisCloud: true,
      login: "rvale",
      name: "Rowan Vale",
      avatar: null,
      commitEmail: "rvale@example.dev",
      commitEmails: [],
      signedInAt: 0,
      signedOutAt: null,
    },
  ],
  workspaces: {},
  signIn: null,
  failure: null,
};

const ON: WebAppAccessView = {
  state: "on",
  connected: true,
  account: {
    issuer: "https://auth.polaris.lux.dev",
    personId: "p1",
    login: "rvale",
    serverLabel: "Polaris Cloud",
  },
  accountId: "a1",
  bindingGone: false,
};

const ROUTE = Schema.decodeUnknownSync(RelayRouteStatus)({
  state: "on",
  url: "wss://relay.polaris.lux.dev/v1",
  connected: true,
  hostAddress: "A".repeat(22),
  hostNoiseKey: "a".repeat(43),
});

const ANSWERS = new Map<string, WebAppAccessView | RelayRouteStatus>([
  ["webAppAccess.status", ON],
  ["relayRoute.status", ROUTE],
]);

export const bridge: PolarisApi = {
  request: (method) => {
    const value = ANSWERS.get(method);

    // SAFETY: each fixture is the output of the request it answers; others are refused.
    return Promise.resolve(
      (value === undefined
        ? { ok: false, error: { code: "Unsupported", message: "preview" } }
        : { ok: true, value }) as never
    );
  },
  subscribe: (kind, _input, listener) => {
    // SAFETY: the accounts feed's item is a PolarisAccountsView.
    const items = [ACCOUNTS] as never;

    if (kind === "accounts") listener.items(items);

    return () => undefined;
  },
  onAppEvent: () => () => undefined,
};

const status: HostView["status"] = {
  state: "connected",
  failure: null,
  attempt: 0,
  since: 0,
  nextAttemptAt: null,
  host: null,
  capabilities: ["linked-devices", "web-app-access"],
  epoch: 1,
  latencyMs: 12,
  lastSeenAt: null,
};

const host: HostView = {
  key: "studio",
  label: "Vega Studio",
  colour: null,
  alias: "studio",
  kind: "ssh",
  proofHarness: false,
  status,
};

const machine: MachineView = {
  daemon: null,
  key: "studio",
  kind: "ssh",
  label: "Vega Studio",
  colour: null,
  alias: "studio",
  target: null,
  enabled: true,
  forwardAgent: false,
  remoteCommand: null,
  status,
  install: null,
};

/** `#web-app/host-access-unknown` and `-missing`: a Daemon that enrols desktop apps, before its answer or refusing. */
const accessVariant = () => {
  const variant = /^#web-app\/host-access-(unknown|missing)$/.exec(location.hash)?.[1];

  if (variant === undefined) return host;

  if (variant === "missing")
    setUserAccess("studio", { standing: "none", code: null, enrolled: [], requests: [] });

  return {
    ...host,
    status: { ...status, capabilities: [...status.capabilities, "user-access.enrolment" as const] },
  };
};

export const mountWebAppHostPreview = (root: HTMLElement) => {
  standInBridge(bridge);
  const store = createStore<AppState>(() => ({ ...initialState, hosts: [accessVariant()] }));

  createRoot(root).render(
    <TooltipProvider>
      <AppProvider
        value={{
          connection: {
            store,
            openSession: () => () => undefined,
            setDensity: () => undefined,
            setAppearance: () => undefined,
          },
          navigation: createNavigation({ app: store, storage: null }),
          commands: createCommandRegistry({ platform: "mac" }),
        }}
      >
        <div className="bg-bg min-h-screen w-[1080px]" data-testid="web-app-preview">
          <HostPage machine={machine} now={NOW} onBack={() => undefined} />
        </div>
      </AppProvider>
      <Toaster />
    </TooltipProvider>
  );
};
