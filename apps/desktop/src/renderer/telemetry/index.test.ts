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

/** The fake answers in promise turns, so by the next macrotask every status check has acted. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let uninstall = () => {};

afterEach(() => uninstall());

const install = (fake: ReturnType<typeof fakeApi>) => {
  const app = createStore<AppState>(() => initialState);
  const nav = createStore<NavState>(() => initialNav);

  uninstall = installClientTelemetry({ api: fake.api, app, nav });

  /** A view change, then the page hiding, which sends the batch. */
  const change = (mode: NavState["mode"]) => {
    nav.setState({ mode });
    window.dispatchEvent(new Event("pagehide"));
  };

  return { change };
};

const REVIEW = { features: [{ feature: "review", count: 1 }] };

test("while Product telemetry collects, a view change reaches main in the next batch", async () => {
  const fake = fakeApi("held");
  const { change } = install(fake);

  await settle();
  change("review");

  expect(fake.records()).toMatchObject([REVIEW]);
});

test("when it is off nothing is recorded, and turning it off stops listening", async () => {
  const fake = fakeApi("off");
  const { change } = install(fake);

  await settle();
  change("review");
  expect(fake.records()).toEqual([]);

  change("orchestrate");
  fake.turn("held");
  await settle();
  change("review");
  expect(fake.records()).toMatchObject([REVIEW]);

  fake.turn("off");
  await settle();
  change("edit");
  expect(fake.records()).toHaveLength(1);
});

test("uninstalled before main says whether to collect, it never starts", async () => {
  const fake = fakeApi("held");
  const { change } = install(fake);

  uninstall();
  await settle();
  change("review");

  expect(fake.records()).toEqual([]);
});
