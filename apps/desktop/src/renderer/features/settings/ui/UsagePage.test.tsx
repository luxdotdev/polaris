import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView, UsageQueryView } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { standInBridge } from "../../bridge.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { UsagePage } from "./UsagePage.tsx";

const usageHost = (key: string, label: string): HostView => {
  const base = hostView(key);

  return { ...base, label, status: { ...base.status, capabilities: ["usage"] } };
};

const view = (input: number): UsageQueryView => ({
  report: {
    buckets: [
      {
        hour: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        harness: "claude",
        model: "opus-5",
        sessionId: null,
        tokens: { input, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, cacheWrite1h: 0 },
        reportedCost: null,
        longContext: [],
      },
    ],
    indexedAt: new Date().toISOString(),
    indexing: false,
    codexbarFound: false,
  },
  estimates: [],
  pricesFetchedAt: null,
});

const PER_HOST = new Map([
  ["mac", view(5_000)],
  ["vm", view(2_000)],
]);

beforeEach(() => {
  const bridge = installFakeBridge();

  bridge.answer("usage.query", ({ hostKey }) => {
    const answer = PER_HOST.get(hostKey);

    return answer === undefined
      ? { ok: false, error: { code: "Unsupported", message: "test" } }
      : { ok: true, value: answer };
  });
});

afterEach(() => {
  cleanup();
  standInBridge(null);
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
};

const figures = () => screen.getByTestId("usage-figures").textContent;

test("choosing a host in By host narrows the figures to it, and choosing it again shows every host", async () => {
  await mount([usageHost("mac", "Mac Studio"), usageHost("vm", "Linux VM")]);

  expect(figures()).toContain("7K");
  expect(figures()).toContain("tokens · 2 hosts");
  expect(screen.getByTestId("usage-host-filter").textContent).toBe("All hosts");

  const vm = screen.getAllByTestId("usage-host").find((r) => r.textContent?.includes("Linux VM"));

  if (vm === undefined) throw new Error("no Linux VM row");
  fireEvent.click(vm);

  expect(figures()).toContain("2K");
  expect(figures()).toContain("tokens · 1 host");
  expect(screen.getByTestId("usage-host-filter").textContent).toBe("Linux VM");
  expect(vm.getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(screen.getByRole("button", { name: "Show all hosts" }));
  expect(figures()).toContain("7K");
});

test("with one host reporting usage there is no host choice and no By host", async () => {
  await mount([usageHost("mac", "Mac Studio"), hostView("pi")]);

  expect(figures()).toContain("5K");
  expect(screen.queryByTestId("usage-host-filter")).toBeNull();
  expect(screen.queryByTestId("usage-by-host")).toBeNull();
});
