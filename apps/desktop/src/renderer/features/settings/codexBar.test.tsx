import "../../test/dom.testing.ts";
import { act, cleanup, render, screen } from "@testing-library/react";
import { PlanLimit, UsageStreamItem } from "@polaris/protocol";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../../shared/api.ts";
import { createCommandRegistry } from "../../routes/commands.ts";
import { hostView } from "../../routes/fixtures.testing.ts";
import { createNavigation } from "../../routes/navigation.ts";
import { AppProvider } from "../../shell/hooks.ts";
import { type AppState, initialState } from "../../store/store.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { usePlanEvidence, usePlanLimits } from "../harness/index.ts";
import { resetLive } from "../harness/live.ts";
import { CodexBarHosts, codexBarStore } from "./codexBar.ts";
import { UNREAD } from "./model/byHost.ts";

const reading = PlanLimit.make({
  provider: "claude",
  account: null,
  source: "harness",
  harness: "claude",
  kind: "weekly",
  scope: null,
  windowMinutes: 10_080,
  usedPercent: 40,
  status: "ok",
  resetsAt: null,
  observedAt: "2026-12-07T09:00:00.000Z",
  plan: "ultra",
});

const usageHost = (key: string): HostView => {
  const base = hostView(key);

  return { ...base, status: { ...base.status, capabilities: ["usage"] } };
};

const Known = ({ hostKey }: { readonly hostKey: string }) => {
  const limits = usePlanLimits(hostKey).length;
  const plans = usePlanEvidence(hostKey).length;

  return <output data-testid={hostKey}>{`${limits} limits, ${plans} plans`}</output>;
};

afterEach(() => {
  cleanup();
  standInBridge(null);
  codexBarStore.setState({}, true);
  resetLive();
});

test("a removed Host's switch, limits and plans are gone when its key comes back; the others stay", () => {
  const bridge = installFakeBridge();
  const [mac, vm] = [usageHost("mac"), usageHost("vm")];
  const app = createStore<AppState>(() => ({ ...initialState, hosts: [mac, vm] }));
  const off = { ...UNREAD, known: true, confirmed: false };

  render(
    <AppProvider
      value={{
        connection: {
          store: app,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation: createNavigation({ app, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <CodexBarHosts />
      <Known hostKey="mac" />
      <Known hostKey="vm" />
    </AppProvider>
  );

  act(() => {
    codexBarStore.setState({ mac: off, vm: off }, true);

    for (const feed of bridge.feeds("plan-limits"))
      feed.listener.items([
        UsageStreamItem.cases.PlanEvidenceChanged.make({
          evidence: {
            provider: "claude",
            account: null,
            plan: "ultra",
            observedAt: reading.observedAt,
          },
        }),
        UsageStreamItem.cases.PlanLimitChanged.make({ limit: reading }),
      ]);
  });
  expect(screen.getByTestId("mac").textContent).toBe("1 limits, 1 plans");

  act(() => app.setState({ hosts: [vm] }));
  act(() => app.setState({ hosts: [mac, vm] }));

  expect(screen.getByTestId("mac").textContent).toBe("0 limits, 0 plans");
  expect(screen.getByTestId("vm").textContent).toBe("1 limits, 1 plans");
  expect(Object.keys(codexBarStore.getState())).toEqual(["vm"]);
});
