import "../../../test/dom.testing.ts";
import { UsageStreamItem } from "@polaris/protocol";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView, Result, UsageQueryView } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { standInBridge } from "../../bridge.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { codexBarStore } from "../codexBar.ts";
import { UsagePage } from "./UsagePage.tsx";

const usageHost = (key: string, label: string): HostView => {
  const base = hostView(key);

  return { ...base, label, status: { ...base.status, capabilities: ["usage"] } };
};

const view = (input: number, indexing = false): UsageQueryView => ({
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
    indexing,
    codexbarFound: false,
  },
  estimates: [],
  pricesFetchedAt: null,
});

type Reply = Result<UsageQueryView>;

let bridge: FakeBridge;

/** Each `usage.query`, held until the test answers it. */
let asked: Array<{
  readonly hostKey: string;
  readonly days: number;
  readonly answer: (r: Reply) => void;
}>;

beforeEach(() => {
  codexBarStore.setState({}, true);
  bridge = installFakeBridge();
  asked = [];
  bridge.answer(
    "usage.query",
    ({ hostKey, from, to }) =>
      new Promise<Reply>((answer) => {
        const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

        asked.push({ hostKey, days, answer });
      })
  );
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

const reply = async (hostKey: string, r: Reply, days?: number) => {
  const i = asked.findIndex(
    (a) => a.hostKey === hostKey && (days === undefined || a.days === days)
  );

  await act(async () => asked.splice(i, 1)[0]?.answer(r));
};

const figures = () => screen.queryByTestId("usage-figures")?.textContent ?? null;

describe("Settings → Usage while a query is out or fails (13-1, 14-4)", () => {
  test("before the first answer it says it is reading, not that there are no tokens", async () => {
    await mount([usageHost("mac", "Mac Studio")]);

    expect(screen.queryByText(/No tokens in the last/)).toBeNull();
    expect(screen.queryByText(/No plan limits reported yet/)).toBeNull();
    expect(screen.getByText("Reading usage…")).not.toBeNull();
  });

  test("a new range never shows the previous range's figures under it", async () => {
    await mount([usageHost("mac", "Mac Studio")]);
    await reply("mac", { ok: true, value: view(5_000) });
    expect(figures()).toContain("5K");

    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "90 days" })));

    expect(figures()).toBeNull();
    expect(screen.getByText("Reading usage…")).not.toBeNull();
  });

  test("a refused query says it couldn't read usage, not that there are no tokens", async () => {
    await mount([usageHost("mac", "Mac Studio")]);
    await reply("mac", {
      ok: false,
      error: { code: "Timeout", message: "The host didn't answer" },
    });

    expect(screen.queryByText(/No tokens in the last/)).toBeNull();
    expect(screen.getByText(/Couldn't read usage/)).not.toBeNull();
  });

  test("one Host that hasn't answered doesn't hold back another's figures", async () => {
    await mount([usageHost("mac", "Mac Studio"), usageHost("vm", "Linux VM")]);
    await reply("mac", { ok: true, value: view(5_000) });

    expect(figures()).toContain("5K");
  });

  test("a query asked before the Daemon said it is indexing doesn't clear 'Indexing usage…'", async () => {
    await mount([usageHost("mac", "Mac Studio")]);
    const [feed] = bridge.feeds("usage");

    await act(async () =>
      feed?.listener.items([
        UsageStreamItem.cases.UsageChanged.make({
          buckets: [],
          indexedAt: new Date().toISOString(),
          indexing: true,
        }),
      ])
    );
    await reply("mac", { ok: true, value: view(5_000, false) });

    expect(screen.getByTestId("usage-indexing")).not.toBeNull();
  });
});
