/** Save a copy test fixtures: a local and a remote Host, and the app around a component. */
import { render } from "@testing-library/react";
import { Toaster, TooltipProvider } from "@polaris/ui";
import { type Capability, HostId, HostInfo } from "@polaris/protocol";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../../shared/api.ts";
import { createCommandRegistry } from "../../routes/commands.ts";
import { hostView } from "../../routes/fixtures.testing.ts";
import { createNavigation } from "../../routes/navigation.ts";
import { AppProvider } from "../../shell/hooks.ts";
import { type AppState, initialState } from "../../store/store.ts";

export const withInfo = (
  host: HostView,
  capabilities: Capability[] = [],
  platform = "linux-arm64"
): HostView => ({
  ...host,
  label: host.kind === "local" ? "This Mac" : "Pi Lab",
  status: {
    ...host.status,
    capabilities,
    host: new HostInfo({
      hostId: HostId.make(`h-${host.key}`),
      hostname: host.key,
      platform,
      daemonVersion: "0.1.0",
      homeDir: "/home/sam",
      startedAt: "2026-12-01T00:00:00.000Z",
    }),
  },
});

export const LOCAL = withInfo(hostView("local"));

export const REMOTE = withInfo(hostView("pi"), ["files.archive", "files.read"]);

/** The app with `hosts`, its real command registry, a tooltip provider and the toaster. */
export const mountApp = (children: ReactNode, hosts: ReadonlyArray<HostView> = [LOCAL, REMOTE]) => {
  const store = createStore<AppState>(() => ({ ...initialState, hosts: [...hosts] }));
  const commands = createCommandRegistry({ platform: "mac" });

  const view = render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation: createNavigation({ app: store, storage: null }),
        commands,
      }}
    >
      <TooltipProvider>
        {children}
        <Toaster />
      </TooltipProvider>
    </AppProvider>
  );

  return { ...view, commands, store };
};
