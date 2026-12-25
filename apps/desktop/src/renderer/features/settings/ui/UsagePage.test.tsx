import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView, UsageQueryView } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { standInBridge } from "../../bridge.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { resetLive } from "../../harness/live.ts";
import { codexBarStore } from "../codexBar.ts";
import type { Limit } from "../model/planLimits.ts";
import { UsagePage } from "./UsagePage.tsx";

const usageHost = (key: string, label: string, sources = false): HostView => {
  const base = hostView(key);

  const capabilities: HostView["status"]["capabilities"] = sources
    ? ["usage", "usage.plan-limit-sources"]
    : ["usage"];

  return { ...base, label, status: { ...base.status, capabilities } };
};

const view = (input: number, codexbarFound = false): UsageQueryView => ({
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
    codexbarFound,
  },
  estimates: [],
  pricesFetchedAt: null,
});

const PER_HOST = new Map([
  ["mac", view(5_000, true)],
  ["vm", view(2_000)],
]);

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();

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
  codexBarStore.setState({}, true);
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

  return store;
};

/** Opens the Plan limits card's Checks menu, where the switches are. */
const openChecks = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Plan limit checks" }));
  });

const figures = () => screen.getByTestId("usage-figures").textContent;

test("choosing a host in By host narrows the figures to it, and choosing it again shows every host", async () => {
  await mount([usageHost("mac", "Vega Studio"), usageHost("vm", "Linux VM")]);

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
  await mount([usageHost("mac", "Vega Studio"), hostView("pi")]);

  expect(figures()).toContain("5K");
  expect(screen.queryByTestId("usage-host-filter")).toBeNull();
  expect(screen.queryByTestId("usage-by-host")).toBeNull();
});

describe("Read limits from CodexBar", () => {
  const codexbarSwitch = () => screen.queryByRole("switch", { name: /Read limits from CodexBar/ });

  test("shows only where CodexBar is found, reads on while unset, and writes nothing until flipped", async () => {
    bridge.answerOk("usage.codexbar", null);
    await mount([usageHost("mac", "Vega Studio", true), usageHost("vm", "Linux VM", true)]);
    await openChecks();

    expect(screen.getAllByRole("switch", { name: /Read limits from CodexBar/ })).toHaveLength(1);
    expect(screen.getByTestId("usage-limit-tools").textContent).toContain("Vega Studio");
    expect(codexbarSwitch()?.getAttribute("aria-checked")).toBe("true");
    expect(bridge.sent("usage.setCodexbar")).toEqual([]);

    await act(async () => {
      fireEvent.click(codexbarSwitch() ?? document.body);
    });

    expect(bridge.sent("usage.setCodexbar")).toEqual([{ hostKey: "mac", enabled: false }]);
    expect(codexbarSwitch()?.getAttribute("aria-checked")).toBe("false");
  });

  test("stays disabled until a slow read answers, then shows what the host stores", async () => {
    let answer: (value: boolean | null) => void = () => undefined;

    bridge.answer(
      "usage.codexbar",
      () =>
        new Promise((resolve) => {
          answer = (value) => resolve({ ok: true, value });
        })
    );
    await mount([usageHost("mac", "Vega Studio", true)]);
    await openChecks();

    expect(codexbarSwitch()?.hasAttribute("disabled")).toBe(true);
    fireEvent.click(codexbarSwitch() ?? document.body);
    expect(bridge.sent("usage.setCodexbar")).toEqual([]);

    await act(async () => answer(false));

    expect(codexbarSwitch()?.hasAttribute("disabled")).toBe(false);
    expect(codexbarSwitch()?.getAttribute("aria-checked")).toBe("false");
  });

  test("a refused write puts the switch back and says why", async () => {
    bridge.answerOk("usage.codexbar", null);
    bridge.refuse("usage.setCodexbar", { code: "NotGranted", message: "only the user can" });
    await mount([usageHost("mac", "Vega Studio", true)]);
    await openChecks();

    await act(async () => {
      fireEvent.click(codexbarSwitch() ?? document.body);
    });

    expect(codexbarSwitch()?.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe(
      "Couldn't save on Vega Studio: only the user can"
    );
  });

  test("a second flip waits for the first write, and a refusal shows what the host still stores", async () => {
    const pending: Array<() => void> = [];

    bridge.answerOk("usage.codexbar", null);
    bridge.answer(
      "usage.setCodexbar",
      () =>
        new Promise((resolve) => {
          pending.push(() =>
            resolve({ ok: false, error: { code: "NotGranted", message: "only the user can" } })
          );
        })
    );
    await mount([usageHost("mac", "Vega Studio", true)]);
    await openChecks();

    await act(async () => {
      fireEvent.click(codexbarSwitch() ?? document.body);
    });
    await act(async () => {
      fireEvent.click(codexbarSwitch() ?? document.body);
    });

    expect(bridge.sent("usage.setCodexbar")).toEqual([{ hostKey: "mac", enabled: false }]);

    await act(async () => {
      for (const refuse of pending) refuse();
    });

    expect(codexbarSwitch()?.getAttribute("aria-checked")).toBe("true");
    expect(codexbarSwitch()?.hasAttribute("disabled")).toBe(false);
  });

  test("a host that becomes eligible during a write doesn't re-read it, so the switch keeps the written value", async () => {
    // A fake Host: reads return what it stores when they run; each answer waits until released.
    const stored = new Map<string, boolean | null>();
    const waiting: Array<() => void> = [];

    const release = async () => {
      for (let i = 0; i < 4; i++) {
        await act(async () => {
          for (const go of waiting.splice(0)) go();
        });
      }
    };

    bridge.answer("usage.query", ({ hostKey }) => ({
      ok: true,
      value: view(hostKey === "mac" ? 5_000 : 2_000, true),
    }));
    bridge.answer("usage.codexbar", ({ hostKey }) => {
      const value = stored.get(hostKey) ?? null;

      return new Promise((resolve) => waiting.push(() => resolve({ ok: true, value })));
    });
    bridge.answer(
      "usage.setCodexbar",
      ({ hostKey, enabled }) =>
        new Promise((resolve) =>
          waiting.push(() => {
            stored.set(hostKey, enabled);
            resolve({ ok: true, value: null });
          })
        )
    );

    const mac = usageHost("mac", "Vega Studio", true);
    const store = await mount([mac]);
    await openChecks();

    await release();
    await act(async () => {
      fireEvent.click(codexbarSwitch() ?? document.body);
    });
    const vm = usageHost("vm", "Linux VM", true);

    await act(async () => {
      store.setState({ hosts: [mac, vm] });
    });
    await act(async () => {
      store.setState({ hosts: [mac, vm, usageHost("pi", "Raspberry Pi", true)] });
    });
    await release();

    const mine = screen
      .getAllByRole("switch", { name: /Read limits from CodexBar/ })
      .map((s) => s.getAttribute("aria-checked"));

    expect(stored.get("mac")).toBe(false);
    expect(mine).toEqual(["false", "true", "true"]);
    // No read of Mac starts while its write is in flight; the write's answer is newer.
    expect(bridge.sent("usage.codexbar").filter((r) => r.hostKey === "mac")).toHaveLength(1);
  });

  const deferred = () => {
    const waiting: Array<() => void> = [];

    const release = async () => {
      await act(async () => {
        for (const go of waiting.splice(0)) go();
      });
    };

    return { waiting, release };
  };

  test("reopened during a write, the page shows the flip and reads only after the write", async () => {
    const { waiting, release } = deferred();

    bridge.answerOk("usage.codexbar", null);
    bridge.answer(
      "usage.setCodexbar",
      () => new Promise((resolve) => waiting.push(() => resolve({ ok: true, value: null })))
    );
    await mount([usageHost("mac", "Vega Studio", true)]);
    await openChecks();
    await act(async () => {
      fireEvent.click(codexbarSwitch() ?? document.body);
    });
    cleanup();
    await mount([usageHost("mac", "Vega Studio", true)]);
    await openChecks();

    expect(codexbarSwitch()?.getAttribute("aria-checked")).toBe("false");
    expect(codexbarSwitch()?.hasAttribute("disabled")).toBe(true);
    expect(bridge.sent("usage.codexbar")).toHaveLength(1);

    await release();

    expect(codexbarSwitch()?.getAttribute("aria-checked")).toBe("false");
    expect(codexbarSwitch()?.hasAttribute("disabled")).toBe(false);
  });

  test("a write started before the page closes still lands, and the next page shows it", async () => {
    const { waiting, release } = deferred();
    const errors: Array<unknown> = [];
    const original = console.error;

    bridge.answerOk("usage.codexbar", null);
    bridge.answer(
      "usage.setCodexbar",
      () => new Promise((resolve) => waiting.push(() => resolve({ ok: true, value: null })))
    );
    await mount([usageHost("mac", "Vega Studio", true)]);
    await openChecks();
    await act(async () => {
      fireEvent.click(codexbarSwitch() ?? document.body);
    });
    cleanup();
    console.error = (...args: Array<unknown>) => errors.push(args);

    try {
      await release();
    } finally {
      console.error = original;
    }

    expect(errors).toEqual([]);
    expect(codexBarStore.getState()["mac"]).toMatchObject({ confirmed: false, op: null });

    bridge.answerOk("usage.codexbar", false);
    await mount([usageHost("mac", "Vega Studio", true)]);
    await openChecks();
    expect(codexbarSwitch()?.getAttribute("aria-checked")).toBe("false");
  });

  test("a refused write's message stays through a later successful read", async () => {
    bridge.answerOk("usage.codexbar", null);
    bridge.refuse("usage.setCodexbar", { code: "NotGranted", message: "only the user can" });
    await mount([usageHost("mac", "Vega Studio", true)]);
    await openChecks();
    await act(async () => {
      fireEvent.click(codexbarSwitch() ?? document.body);
    });
    cleanup();
    await mount([usageHost("mac", "Vega Studio", true)]);
    await openChecks();

    expect(bridge.sent("usage.codexbar")).toHaveLength(2);
    expect(codexbarSwitch()?.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe(
      "Couldn't save on Vega Studio: only the user can"
    );
  });

  interface LossyHost {
    stored: boolean | null;
    readonly lose: Array<() => void>;
  }

  /** A Host that stores what it is sent, whose connection loses the write's reply when told to. */
  const lossyHost = () => {
    const host: LossyHost = { stored: null, lose: [] };

    bridge.answer("usage.codexbar", () => ({ ok: true, value: host.stored }));
    bridge.answer("usage.setCodexbar", ({ enabled }) => {
      host.stored = enabled;

      return new Promise((resolve) =>
        host.lose.push(() =>
          resolve({ ok: false, error: { code: "RpcClientError", message: "socket closed" } })
        )
      );
    });

    return host;
  };

  const reconnected = (epoch: number): HostView => {
    const mac = usageHost("mac", "Vega Studio", true);

    return { ...mac, status: { ...mac.status, epoch } };
  };

  test("a write whose reply is lost across a reconnect ends on what the host stored", async () => {
    const host = lossyHost();
    const store = await mount([reconnected(1)]);
    await openChecks();

    await act(async () => {
      fireEvent.click(codexbarSwitch() ?? document.body);
    });
    await act(async () => store.setState({ hosts: [reconnected(2)] }));
    // Never beside the write still in flight.
    expect(bridge.sent("usage.codexbar")).toHaveLength(1);

    await act(async () => host.lose.splice(0).forEach((lose) => lose()));

    expect(host.stored).toBe(false);
    expect(codexbarSwitch()?.getAttribute("aria-checked")).toBe("false");
    expect(codexbarSwitch()?.hasAttribute("disabled")).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(bridge.sent("usage.codexbar")).toHaveLength(2);
  });

  test("a lost reply reads nothing once the page is gone; the next page reads the host", async () => {
    const host = lossyHost();

    await mount([reconnected(1)]);

    await openChecks();
    await act(async () => {
      fireEvent.click(codexbarSwitch() ?? document.body);
    });
    cleanup();
    await act(async () => host.lose.splice(0).forEach((lose) => lose()));
    expect(bridge.sent("usage.codexbar")).toHaveLength(1);

    await mount([reconnected(2)]);

    await openChecks();
    expect(codexbarSwitch()?.getAttribute("aria-checked")).toBe("false");
    expect(codexbarSwitch()?.hasAttribute("disabled")).toBe(false);
  });

  test("reads off only when the host's setting is false", async () => {
    bridge.answerOk("usage.codexbar", false);
    await mount([usageHost("mac", "Vega Studio", true)]);
    await openChecks();

    expect(codexbarSwitch()?.getAttribute("aria-checked")).toBe("false");
  });

  test("is hidden on a Daemon without plan limit sources, even with CodexBar found", async () => {
    await mount([usageHost("mac", "Vega Studio")]);
    await openChecks();

    expect(codexbarSwitch()).toBeNull();
    expect(bridge.sent("usage.codexbar")).toEqual([]);
  });
});

describe("plan limits for many providers", () => {
  const reading = (provider: string): Limit => ({
    provider,
    harness: null,
    account: null,
    source: "codexbar",
    kind: "five-hour",
    scope: null,
    windowMinutes: 300,
    usedPercent: 40,
    status: "ok",
    resetsAt: null,
    observedAt: new Date().toISOString(),
    plan: null,
    weeklyPerSession: null,
  });

  const report = async (providers: ReadonlyArray<string>) => {
    await mount([usageHost("mac", "Vega Studio", true)]);
    await openChecks();
    const [feed] = bridge.feeds("usage");

    await act(async () => {
      feed?.listener.items(
        providers.map((p) => ({ _tag: "PlanLimitChanged" as const, limit: reading(p) }))
      );
    });

    return screen.getByTestId("plan-limit-rows");
  };

  test("four providers fit on the page", async () => {
    const rows = await report(["alpha", "beta", "gamma", "delta"]);

    expect(rows.getAttribute("data-scrolls")).toBe("false");
  });

  test("a PlanLimitRemoved drops that account's five-hour window and keeps the rest", async () => {
    await mount([usageHost("mac", "Vega Studio", true)]);
    await openChecks();
    const [feed] = bridge.feeds("usage");

    const claude = (account: string, kind: "five-hour" | "weekly"): Limit => ({
      ...reading("claude"),
      account,
      kind,
      windowMinutes: kind === "five-hour" ? 300 : 10_080,
    });

    await act(async () => {
      feed?.listener.items(
        [claude("a", "five-hour"), claude("a", "weekly"), claude("b", "five-hour")].map(
          (limit) => ({ _tag: "PlanLimitChanged" as const, limit })
        )
      );
    });
    expect(screen.getAllByTestId("plan-window")).toHaveLength(3);

    await act(async () => {
      feed?.listener.items([
        { _tag: "PlanLimitRemoved" as const, provider: "claude", account: "a", kind: "five-hour" },
      ]);
    });

    const labels = screen.getAllByTestId("plan-window").map((w) => w.textContent ?? "");
    expect(labels).toHaveLength(2);
    expect(labels.filter((l) => /5-hour/i.test(l))).toHaveLength(1);
  });

  test("switching CodexBar off drops its rows at once; a fresh reading brings them back once on", async () => {
    bridge.answerOk("usage.codexbar", null);
    bridge.answerOk("usage.setCodexbar", null);
    await mount([usageHost("mac", "Vega Studio", true)]);
    await openChecks();
    const [feed] = bridge.feeds("usage");
    const own: Limit = { ...reading("codex"), source: "harness", harness: "codex" };

    const send = (limits: ReadonlyArray<Limit>) =>
      act(async () => {
        feed?.listener.items(limits.map((limit) => ({ _tag: "PlanLimitChanged" as const, limit })));
      });

    const sources = () => screen.getAllByTestId("plan-source").map((n) => n.textContent);

    const flip = () =>
      act(async () => {
        fireEvent.click(screen.getByRole("switch", { name: /Read limits from CodexBar/ }));
      });

    await send([reading("claude"), own]);
    expect(sources()).toContain("from CodexBar");

    await flip();
    expect(sources()).not.toContain("from CodexBar");
    expect(sources()).toHaveLength(1);

    await send([reading("claude")]);
    expect(sources()).not.toContain("from CodexBar");

    await flip();
    expect(sources()).not.toContain("from CodexBar");

    await send([reading("claude")]);
    expect(sources()).toContain("from CodexBar");
  });

  test("a fifth scrolls inside the card, each row's source last", async () => {
    const rows = await report(["alpha", "beta", "gamma", "delta", "epsilon"]);

    expect(rows.getAttribute("data-scrolls")).toBe("true");
    expect(screen.getAllByTestId("plan-source").map((n) => n.textContent)).toEqual(
      Array.from({ length: 5 }, () => "from CodexBar")
    );
  });
});
