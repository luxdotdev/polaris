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
  const store = createStore<AppState>(() => ({ ...initialState, hosts: [...hosts] }));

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

  return store;
};

const onEpoch = (host: HostView, epoch: number): HostView => ({
  ...host,
  status: { ...host.status, epoch },
});

const NO_LIMITS = /No plan limits reported yet/;

const hostRow = (label: string) => {
  const row = screen.getAllByTestId("usage-host").find((r) => r.textContent?.includes(label));

  if (row === undefined) throw new Error(`no By host row for ${label}`);

  return row;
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

describe("Settings → Usage, Plan limits beside the range's query (13-1)", () => {
  test("a failed query says nothing about plan limits: the Tokens card already says it failed", async () => {
    await mount([usageHost("mac", "Mac Studio")]);
    await reply("mac", { ok: false, error: { code: "Timeout", message: "No answer" } });

    expect(screen.getByText(/Couldn't read usage/)).not.toBeNull();
    expect(screen.queryByText(NO_LIMITS)).toBeNull();
  });

  test("a new range keeps saying no plan limits were reported: limits don't depend on the range", async () => {
    await mount([usageHost("mac", "Mac Studio")]);
    await reply("mac", { ok: true, value: view(5_000) });
    expect(screen.getByText(NO_LIMITS)).not.toBeNull();

    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "90 days" })));

    expect(screen.getByText(NO_LIMITS)).not.toBeNull();
  });
});

describe("Settings → Usage, By host while a Host is out or failed (13-1)", () => {
  test("a Host still reading says so instead of 0 tokens", async () => {
    await mount([usageHost("mac", "Mac Studio"), usageHost("vm", "Linux VM")]);
    await reply("mac", { ok: true, value: view(5_000) });

    expect(hostRow("Linux VM").textContent).toContain("Reading…");
    expect(hostRow("Mac Studio").textContent).toContain("5K");
  });

  test("a Host whose query failed says so instead of 0 tokens", async () => {
    await mount([usageHost("mac", "Mac Studio"), usageHost("vm", "Linux VM")]);
    await reply("mac", { ok: true, value: view(5_000) });
    await reply("vm", { ok: false, error: { code: "Timeout", message: "No answer" } });

    expect(hostRow("Linux VM").textContent).toContain("Couldn't read");
  });
});

describe("Settings → Usage across a reconnect or a broken request (14-4)", () => {
  test("a Host that failed is asked again when it reconnects", async () => {
    const mac = usageHost("mac", "Mac Studio");
    const store = await mount([mac]);

    await reply("mac", { ok: false, error: { code: "Timeout", message: "No answer" } });
    await act(async () => store.setState({ hosts: [onEpoch(mac, 2)] }));
    await reply("mac", { ok: true, value: view(5_000) });

    expect(figures()).toContain("5K");
  });

  test("a request that rejects says it couldn't read usage instead of reading forever", async () => {
    bridge.answer("usage.query", () => Promise.reject(new Error("bridge gone")));
    await mount([usageHost("mac", "Mac Studio")]);

    expect(screen.queryByText("Reading usage…")).toBeNull();
    expect(screen.getByText(/Couldn't read usage/)).not.toBeNull();
  });
});
