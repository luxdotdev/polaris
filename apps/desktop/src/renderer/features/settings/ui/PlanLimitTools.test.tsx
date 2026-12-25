import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { type Capability, PlanLimit, UsageStreamItem } from "@polaris/protocol";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { resetLive } from "../../harness/live.ts";
import { codexBarStore } from "../codexBar.ts";
import { planLimitTools } from "../planLimitTools.ts";
import { UsagePage } from "./UsagePage.tsx";

const OLD: ReadonlyArray<Capability> = ["usage", "usage.plan-limit-sources"];

const NEW: ReadonlyArray<Capability> = [...OLD, "usage.plan-limit-tools"];

const usageHost = (
  key: string,
  label: string,
  capabilities: ReadonlyArray<Capability> = NEW
): HostView => {
  const base = hostView(key);

  return { ...base, label, status: { ...base.status, capabilities } };
};

let bridge: FakeBridge;

/** What each fake Host stores. */
let stored: Map<string, boolean>;

beforeEach(() => {
  stored = new Map();
  bridge = installFakeBridge();
  bridge.answerOk("usage.query", {
    report: { buckets: [], indexedAt: null, indexing: false, codexbarFound: true },
    estimates: [],
    pricesFetchedAt: null,
  });
  bridge.answerOk("usage.codexbar", null);
  bridge.answer("usage.planLimitTools", ({ hostKey }) => ({
    ok: true,
    value: stored.get(hostKey) ?? true,
  }));
  bridge.answer("usage.setPlanLimitTools", ({ hostKey, enabled }) => {
    stored.set(hostKey, enabled);

    return { ok: true, value: null };
  });
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  codexBarStore.setState({}, true);
  planLimitTools.reset();
  resetLive();
});

const mount = async (hosts: ReadonlyArray<HostView>) => {
  const store = createStore<AppState>(() => ({ ...initialState, hosts }));

  await act(async () => {
    render(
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
        <UsagePage />
      </AppProvider>
    );
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Plan limit checks" }));
  });
};

const checks = () => screen.getAllByRole("switch", { name: /Check plan limits/ });

const isOn = (el: HTMLElement | undefined) => el?.getAttribute("aria-checked") === "true";

const flip = (el: HTMLElement | undefined) =>
  act(async () => {
    fireEvent.click(el ?? document.body);
  });

/** What the Plan limits card says of its checks: under the limits, or in place of them. */
const offText = () =>
  [screen.queryByTestId("plan-limits-off"), screen.queryByTestId("plan-limits-none")]
    .map((el) => el?.textContent ?? "")
    .find((text) => text.includes("checks are off"));

test("turning the checks off stores it on that Host, the limits say so, and CodexBar's switch goes with it", async () => {
  await mount([usageHost("mac", "Vega Studio")]);

  expect(checks().map(isOn)).toEqual([true]);
  expect(offText()).toBeUndefined();

  await flip(checks()[0]);

  expect(stored.get("mac")).toBe(false);
  expect(checks().map(isOn)).toEqual([false]);
  expect(offText()).toBe(
    "Plan limit checks are off on Vega StudioA harness reports its limits as it runs"
  );
  const codexbar = screen.getByRole("switch", { name: /Read limits from CodexBar/ });
  expect(codexbar.hasAttribute("disabled")).toBe(true);

  await flip(checks()[0]);
  expect(stored.get("mac")).toBe(true);
  expect(offText()).toBeUndefined();
});

test("limits another Host or a harness reports stay, with the Host that is off named under them", async () => {
  stored.set("vm", false);
  await mount([usageHost("mac", "Vega Studio"), usageHost("vm", "Linux VM")]);

  await act(async () => {
    for (const feed of bridge.feeds("usage"))
      feed.listener.items([
        UsageStreamItem.cases.PlanLimitChanged.make({
          limit: PlanLimit.make({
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
            plan: "max",
          }),
        }),
      ]);
  });

  expect(screen.getAllByTestId("plan-window")).toHaveLength(1);
  expect(offText()).toBe("Plan limit checks are off on Linux VM");
});

test("an older Host's row reads on, can't be flipped, says why, and is never asked", async () => {
  await mount([usageHost("pi", "Raspberry Pi", OLD), usageHost("mac", "Vega Studio")]);

  expect(checks().map(isOn)).toEqual([true, true]);
  expect(checks().map((el) => el.hasAttribute("disabled"))).toEqual([true, false]);
  expect(screen.getAllByTestId("usage-limit-host")[0]?.textContent).toContain(
    "Needs a newer daemon to turn this off"
  );
  await flip(checks()[0]);
  expect(bridge.sent("usage.setPlanLimitTools")).toEqual([]);
  expect(bridge.sent("usage.planLimitTools")).toEqual([{ hostKey: "mac" }]);
  expect(offText()).toBeUndefined();
});

test("a refused flip goes back to what the Host stores", async () => {
  bridge.refuse("usage.setPlanLimitTools", { code: "NotGranted", message: "only the user can" });
  await mount([usageHost("mac", "Vega Studio")]);
  await flip(checks()[0]);

  expect(checks().map(isOn)).toEqual([true]);
  expect(offText()).toBeUndefined();
});
