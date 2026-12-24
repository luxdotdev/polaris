import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { dismissToast } from "@polaris/ui";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { hostDefaults } from "../hostDefaults.ts";
import type { HostDefaults } from "../model/constellationDefaults.ts";
import type { HostResourcesSnapshot, WorkerCap } from "../model/resources.ts";
import { resetResourcesClient, type ResourcesClient, setResourcesClient } from "../resources.ts";
import { ConstellationsPage, INSPECTOR_HARNESSES, LEAD_HARNESSES } from "./ConstellationsPage.tsx";
import { harnessOptions } from "./ReviewerChoice.tsx";

afterEach(() => {
  cleanup();
  hostDefaults.reset();
  standInBridge(null);
  dismissToast();
  resetResourcesClient();
});

const snapshot = (workerCap: WorkerCap): HostResourcesSnapshot => ({
  resources: [],
  resourceLeases: [],
  waiting: [],
  overdueLeaseIds: [],
  workerCap,
});

/** A fake daemon per host; records every cap change, which this page must never make. */
const fake = (caps: Readonly<Record<string, WorkerCap>>) => {
  const setCaps: Array<[string, number | null]> = [];

  const answer = (hostKey: string) => {
    const cap = caps[hostKey];

    return Promise.resolve(
      cap === undefined
        ? ({ ok: false, error: { code: "Unsupported", message: "no" } } as const)
        : ({ ok: true, value: snapshot(cap) } as const)
    );
  };

  const client: ResourcesClient = {
    get: answer,
    declare: answer,
    remove: answer,
    release: answer,
    setCap: (hostKey, cap) => {
      setCaps.push([hostKey, cap]);

      return answer(hostKey);
    },
  };

  setResourcesClient(client);

  return setCaps;
};

const NONE: HostDefaults = { defaults: null, backend: null, ui: null, inspector: null };

const withDefaults = (host: HostView): HostView => ({
  ...host,
  status: { ...host.status, capabilities: ["constellation.defaults"] },
});

/** Daemons that keep their defaults in `held`, which a test reads and changes as the CLI would. */
const daemons = (held: Record<string, HostDefaults>): FakeBridge => {
  const bridge = installFakeBridge();

  bridge.answer("constellation.defaults.get", ({ hostKey }) => ({
    ok: true,
    value: { settings: held[hostKey] ?? NONE },
  }));
  bridge.answer("constellation.defaults.change", ({ hostKey, change }) => {
    held[hostKey] = { ...(held[hostKey] ?? NONE), [change.key]: change.value };

    return { ok: true, value: null };
  });

  return bridge;
};

const mount = async (
  hosts: ReadonlyArray<HostView> = [
    withDefaults(hostView("studio")),
    withDefaults(hostView("vm")),
    hostView("pi", "offline"),
  ]
) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts,
  }));

  const navigation = createNavigation({ app: store, storage: null });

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
          navigation,
          commands: createCommandRegistry({ platform: "mac" }),
        }}
      >
        <ConstellationsPage />
      </AppProvider>
    );
  });

  return Object.assign(navigation, { hosts: store });
};

const card = (id: string) => within(screen.getByTestId(id));

/** The rows of Workers start on as they read: Harness, Model and Effort. */
const rows = () =>
  card("constellation-defaults")
    .getAllByTestId("worker-role")
    .map((row) =>
      within(row)
        .getAllByRole("combobox")
        .map((chip) => chip.textContent?.replace(/^(Harness|Model|Effort)/, ""))
    );

const pickOption = async (chip: HTMLElement, option: string) => {
  await act(async () => {
    fireEvent.keyDown(chip, { key: "ArrowDown" });
  });
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("option", { name: option }), { key: "Enter" });
  });
};

const pickHost = async (label: string) => {
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("button", { name: /^Host: / }), { key: "Enter" });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitemradio", { name: new RegExp(label) }));
  });
};

test("Workers at once shows each host's slots read-only, and Hosts… is where they change", async () => {
  const setCaps = fake({
    studio: { cap: 12, default: 4, working: 2, waiting: 0 },
    vm: { cap: 4, default: 2, working: 3, waiting: 1 },
  });

  const navigation = await mount();
  const card = within(screen.getByTestId("workers-at-once"));

  expect(card.getAllByTestId("worker-count").map((el) => el.textContent)).toEqual([
    "2 / 12",
    "3 / 4",
  ]);
  expect(card.getByText("5 working · 11 free · 1 waiting")).not.toBeNull();
  expect(card.getByText("Offline")).not.toBeNull();

  // Display only: the one control is the link to Hosts.
  expect(card.getAllByRole("button").map((b) => b.textContent)).toEqual(["Hosts…"]);
  expect(card.queryByRole("spinbutton")).toBeNull();
  expect(card.queryByRole("textbox")).toBeNull();

  fireEvent.click(card.getByRole("button", { name: "Hosts…" }));
  expect(navigation.store.getState().settings?.section).toBe("hosts");
  expect(setCaps).toEqual([]);
});

test("a daemon that doesn't run workers says so instead of drawing empty slots", async () => {
  fake({ studio: { cap: 2, default: 2, working: 0, waiting: 0 } });
  await mount();
  const card = within(screen.getByTestId("workers-at-once"));

  expect(card.getByText("This daemon doesn't run workers")).not.toBeNull();
  expect(card.getAllByTestId("worker-slots")).toHaveLength(1);
});

test("usage per constellation is on Usage, one click away", async () => {
  fake({});
  const navigation = await mount();

  fireEvent.click(screen.getByRole("button", { name: "Open usage" }));
  expect(navigation.store.getState().settings?.section).toBe("usage");
});

describe("each host's own defaults (ENG-1724)", () => {
  const FX = { harness: "fx", model: "gpt-6.2-sol", effort: "medium" };
  const NEON = { harness: "antigravity", model: "gemini-4-neon-medium" };

  const held = () => ({
    studio: { ...NONE, backend: FX, defaults: NEON, claimCoalescingMs: 20_000 },
    vm: { ...NONE, backend: { harness: "claude" }, navigator: true },
  });

  test("the page shows what the picked host's daemon holds, the default for other tasks too", async () => {
    fake({});
    daemons(held());
    await mount();

    expect(rows()).toEqual([
      ["fx", "GPT-6.2-Sol", "Medium"],
      ["Automatic"],
      ["Antigravity CLI", "Gemini-4-Neon-Medium", "Default"],
    ]);

    await pickHost("vm");

    expect(rows().map(([harness]) => harness)).toEqual(["Claude Code", "Automatic", "Automatic"]);
    expect(card("constellation-navigator").getByRole("switch").getAttribute("aria-checked")).toBe(
      "true"
    );
  });

  test("connecting, reconnecting and looking at each host writes nothing", async () => {
    fake({});
    const settings: Record<string, HostDefaults> = held();
    const bridge = daemons(settings);
    const { hosts } = await mount();

    await pickHost("vm");
    await act(async () =>
      hosts.setState((s) => ({
        hosts: s.hosts.map((h) => ({ ...h, status: { ...h.status, epoch: 2 } })),
      }))
    );

    expect(bridge.sent("constellation.defaults.get").map((r) => r.hostKey)).toEqual([
      "studio",
      "vm",
      "vm",
    ]);
    expect(bridge.sent("constellation.defaults.change")).toEqual([]);
    expect(settings).toEqual(held());
  });

  test("a change writes that setting on that host alone, over nothing set since the page read", async () => {
    fake({});
    const settings: Record<string, HostDefaults> = held();
    const bridge = daemons(settings);

    await mount();
    // The CLI sets the backend's while the page still shows the old one.
    settings["studio"] = { ...held().studio, backend: { harness: "claude" } };
    const ui = card("constellation-defaults").getAllByTestId("worker-role")[1]!;

    await pickOption(within(ui).getByRole("combobox", { name: "Harness" }), "Codex");

    expect(bridge.sent("constellation.defaults.change")).toEqual([
      { hostKey: "studio", change: { key: "ui", value: { harness: "codex" } } },
    ]);
    expect(settings).toEqual({
      studio: { ...held().studio, backend: { harness: "claude" }, ui: { harness: "codex" } },
      vm: held().vm,
    });
    expect(rows().map(([harness]) => harness)).toEqual(["Claude Code", "Codex", "Antigravity CLI"]);
  });

  test("a value set elsewhere shows when the user comes back to the window", async () => {
    fake({});
    const settings: Record<string, HostDefaults> = held();

    daemons(settings);
    await mount();
    settings["studio"] = { ...NONE, backend: { harness: "claude" } };
    await act(async () => void window.dispatchEvent(new Event("focus")));

    expect(rows().map(([harness]) => harness)).toEqual(["Claude Code", "Automatic", "Automatic"]);
  });

  test("a refused change goes back to the host's value", async () => {
    fake({});
    const bridge = daemons(held());

    bridge.refuse("constellation.defaults.change", { code: "SettingsError", message: "disk full" });
    await mount();
    await act(
      async () => void fireEvent.click(card("constellation-navigator").getByRole("switch"))
    );

    expect(card("constellation-navigator").getByRole("switch").getAttribute("aria-checked")).toBe(
      "false"
    );
  });

  test("a host that can't be read says why instead of showing built-in values", async () => {
    fake({});
    const bridge = daemons(held());

    bridge.refuse("constellation.defaults.get", { code: "Timeout", message: "No answer" });
    await mount([withDefaults(hostView("studio")), hostView("vm")]);
    expect(screen.getByText("Couldn't read studio's settings: No answer")).not.toBeNull();
    expect(screen.queryByTestId("worker-role")).toBeNull();

    await pickHost("vm");
    expect(
      screen.getByText("Constellation defaults need a newer daemon on this host")
    ).not.toBeNull();
  });

  test("a host that drops keeps its last values on show, and they can't be changed", async () => {
    fake({});
    daemons(held());
    const { hosts } = await mount([withDefaults(hostView("studio"))]);

    await act(async () =>
      hosts.setState({ hosts: [withDefaults(hostView("studio", "reconnecting"))] })
    );

    expect(screen.getByText(/studio isn't connected; these are the last/)).not.toBeNull();
    expect(screen.getAllByTestId("worker-role")[0]?.closest("[inert]")).not.toBeNull();
  });
});

test("the inspector starts on the lead's harness and model until one is chosen", async () => {
  fake({});
  daemons({});
  await mount();
  const card = within(screen.getByTestId("constellation-inspector"));

  expect(card.getByRole("combobox", { name: "Harness" }).textContent).toContain("Automatic");
  // No model or effort to pick while the lead's are used.
  expect(card.queryByRole("combobox", { name: "Model" })).toBeNull();
  expect(card.getByText(/Automatic uses the lead's harness and model/)).not.toBeNull();
});

test("the inspector's harness choices are the ones that hold it read-only, and one saved before", () => {
  const labels = (saved: string | null) =>
    harnessOptions(true, INSPECTOR_HARNESSES, saved).map((o) => o.label);

  expect(labels(null)).toEqual(["Automatic", "Claude Code", "Codex"]);
  expect(labels("antigravity")).toContain("Antigravity CLI");
});

test("the navigator is an experimental switch, off until chosen, saved on the host", async () => {
  fake({});
  const settings: Record<string, HostDefaults> = {};
  daemons(settings);
  await mount();
  const card = within(screen.getByTestId("constellation-navigator"));

  expect(card.getByText("Experimental")).not.toBeNull();
  expect(
    card.getByText(
      "The session that starts a constellation watches its lead and brings you only what needs you. Applies when a constellation starts; running ones keep their mode."
    )
  ).not.toBeNull();

  const toggle = card.getByRole("switch", { name: /Start constellations with a navigator/ });
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  await act(async () => void fireEvent.click(toggle));
  expect(settings).toEqual({ studio: { ...NONE, navigator: true } });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
});

describe("where a navigator's lead starts (ENG-1763)", () => {
  const lead = () => card("constellation-navigator").getByTestId("worker-role");

  test("shows what the host holds, and a pick writes that setting alone", async () => {
    fake({});

    const bridge = daemons({
      studio: { ...NONE, navigatorLead: { harness: "claude", model: "claude-opus-5-6" } },
    });

    await mount();

    expect(within(lead()).getByRole("combobox", { name: "Harness" }).textContent).toContain(
      "Claude Code"
    );
    expect(within(lead()).getByRole("combobox", { name: "Model" }).textContent).toContain(
      "Opus 5.6"
    );

    await pickOption(within(lead()).getByRole("combobox", { name: "Harness" }), "Codex");
    expect(bridge.sent("constellation.defaults.change")).toEqual([
      { hostKey: "studio", change: { key: "navigatorLead", value: { harness: "codex" } } },
    ]);
  });

  test("is Automatic when the host leaves it unset", async () => {
    fake({});
    daemons({});
    await mount();

    expect(within(lead()).getByRole("combobox", { name: "Harness" }).textContent).toContain(
      "Automatic"
    );
    expect(within(lead()).getByText(/Automatic picks a different harness or model/)).not.toBeNull();
  });

  test("offers no harness that can't lead", () => {
    const labels = harnessOptions(true, LEAD_HARNESSES, null).map((o) => o.label);

    expect(labels).toContain("OpenCode");
    expect(labels).not.toContain("fx");
    expect(labels.some((label) => label.startsWith("Muse"))).toBe(false);
  });
});
