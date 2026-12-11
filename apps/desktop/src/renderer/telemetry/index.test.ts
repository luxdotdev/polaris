import { afterEach, expect, test } from "bun:test";
import { DEFAULT_PRODUCT_TELEMETRY_SETTINGS } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import type { AppEvent } from "../../shared/api.ts";
import { initialNav, type NavState } from "../routes/selection.ts";
import { initialState, type AppState } from "../store/store.ts";
import { polaris, standInBridge } from "../features/bridge.ts";
import { status } from "../features/settings/telemetry/fixtures.testing.tsx";
import { installFakeBridge } from "../test/bridge.testing.ts";
import { installClientTelemetry } from "./index.ts";

afterEach(() => standInBridge(null));

const fakeApi = (state: "off" | "held") => {
  const fake = installFakeBridge();
  let listener: ((event: AppEvent) => void) | null = null;
  let current = state;

  fake.answer("telemetry.client.status", () => ({
    ok: true,
    value: status({ state: current, lastReportHour: null }),
  }));

  return {
    api: {
      request: polaris().request,
      onAppEvent: (next: (event: AppEvent) => void) => {
        listener = next;

        return () => {
          listener = null;
        };
      },
    },
    records: () => fake.sent("telemetry.client.record"),
    turn: (next: "off" | "held") => {
      current = next;
      listener?.({
        kind: "product-telemetry",
        productTelemetry: DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
      });
    },
  };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const stores = () => ({
  app: createStore<AppState>(() => initialState),
  nav: createStore<NavState>(() => initialNav),
});

test("while Product telemetry collects, a view change reaches main in the next batch", async () => {
  const fake = fakeApi("held");
  const { app, nav } = stores();
  const uninstall = installClientTelemetry({ api: fake.api, app, nav });
  await settle();

  nav.setState({ mode: "review" });
  window.dispatchEvent(new Event("pagehide"));

  expect(fake.records()).toEqual([
    expect.objectContaining({ features: [{ feature: "review", count: 1 }] }),
  ]);
  uninstall();
});

test("when it is off nothing is recorded, and turning it off stops listening", async () => {
  const off = fakeApi("off");
  const first = stores();
  const uninstallOff = installClientTelemetry({ api: off.api, ...first });
  await settle();
  first.nav.setState({ mode: "review" });
  window.dispatchEvent(new Event("pagehide"));
  expect(off.records()).toEqual([]);
  uninstallOff();

  const held = fakeApi("held");
  const second = stores();
  const uninstall = installClientTelemetry({ api: held.api, ...second });
  await settle();
  held.turn("off");
  await settle();
  second.nav.setState({ mode: "edit" });
  window.dispatchEvent(new Event("pagehide"));
  expect(held.records()).toEqual([]);
  uninstall();
});
