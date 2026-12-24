import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Capability } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { DEFAULT_SESSION_PREFS } from "../../../../shared/sessionPrefs.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { polaris, standInBridge } from "../../bridge.ts";
import { connectSettings, settingsStore } from "../store.ts";
import { SessionsPage } from "./SessionsPage.tsx";

let fake: FakeBridge;

let disconnect: () => void;

beforeEach(() => {
  fake = installFakeBridge();
  fake.refuse("settings.get", { code: "Unsupported", message: "not in this test" });
  disconnect = connectSettings(polaris());
  settingsStore.setState({
    sessions: { ...DEFAULT_SESSION_PREFS, workspaceAcceptBranch: { "mac/dotfiles": "current" } },
  });
});

afterEach(() => {
  cleanup();
  disconnect();
  standInBridge(null);
  settingsStore.setState(settingsStore.getInitialState(), true);
});

const mount = (dotfilesIsGit = true, hosts = [{ ...hostView("mac"), label: "Vega Studio" }]) => {
  const state: AppState = {
    ...initialState,
    hosts,
    hostModels: {
      mac: hostModel([{ id: "polaris" }, { id: "dotfiles", isGitRepo: dotfilesIsGit }]),
    },
  };

  const store = createStore<AppState>(() => state);

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <SessionsPage />
      </TooltipProvider>
    </AppProvider>
  );

  const card = (title: string) => {
    const found = screen.getAllByRole("heading").find((h) => h.textContent === title);
    const section = found?.closest("section");

    if (section == null) throw new Error(`no card ${title}`);

    return within(section);
  };

  return { card };
};

test("While sessions run counts the notifications that are on, and a switch saves", () => {
  const { card } = mount();
  const running = card("While sessions run");

  expect(running.getByText("4 of 5 notifications on")).toBeTruthy();

  act(() => {
    fireEvent.click(running.getByRole("switch", { name: "When a session needs you" }));
  });

  expect(fake.sent("settings.setSessions")).toEqual([{ patch: { notifyNeedsYou: false } }]);
  expect(running.getByText("3 of 5 notifications on")).toBeTruthy();
});

test("a workspace that commits differently names its host, and × makes it follow again", () => {
  const { card } = mount();
  const accepting = card("Accepting work");

  expect(accepting.getByText("Vega Studio · overrides")).toBeTruthy();
  expect(accepting.getByText("1 workspace differs")).toBeTruthy();

  act(() => {
    fireEvent.click(accepting.getByRole("button", { name: "Remove the override for dotfiles" }));
  });

  expect(fake.sent("settings.setSessions")).toEqual([{ patch: { workspaceAcceptBranch: {} } }]);
  expect(accepting.getByText("Every workspace commits alike")).toBeTruthy();
});

test("an override for a workspace that isn't a git repo still names it and its host", () => {
  const { card } = mount(false);
  const accepting = card("Accepting work");

  expect(accepting.getByText("dotfiles")).toBeTruthy();
  expect(accepting.getByText("Vega Studio · overrides")).toBeTruthy();
});

const suggestedReplies = () => {
  const found = screen
    .getAllByRole("heading")
    .find((h) => h.textContent?.startsWith("Suggested replies"));

  const section = found?.closest("section");

  if (section == null) throw new Error("no Suggested replies card");

  return within(section);
};

test("suggested replies start off with an automatic fallback, and the switch saves", () => {
  mount();
  const card = suggestedReplies();

  expect(card.getByText("Off")).toBeTruthy();
  expect(card.getByRole("combobox", { name: "Harness" }).textContent).toContain("Automatic");

  act(() => {
    fireEvent.click(card.getByRole("switch", { name: "Suggest replies" }));
  });

  expect(fake.sent("settings.setSessions")).toEqual([
    { patch: { suggestedReplies: { enabled: true, fallback: null } } },
  ]);
});

test("suggested replies state the cost once, on the fallback's model", () => {
  settingsStore.setState({
    sessions: {
      ...DEFAULT_SESSION_PREFS,
      suggestedReplies: {
        enabled: true,
        fallback: { harness: "claude", model: "claude-haiku-5-5", effort: null },
      },
    },
  });
  mount();

  expect(
    suggestedReplies().getByText(
      "Polaris writes each one with a small request on Haiku 5.5 after each turn."
    )
  ).toBeTruthy();
});

test("a Daybreak pick names the hosts that use Automatic instead, and nothing without Daybreak", () => {
  const named = (key: string, label: string, capabilities: ReadonlyArray<Capability>) => {
    const base = hostView(key);

    return { ...base, label, status: { ...base.status, capabilities: [...capabilities] } };
  };

  const pick = (daybreak: boolean) =>
    settingsStore.setState({
      sessions: {
        ...DEFAULT_SESSION_PREFS,
        suggestedReplies: {
          enabled: true,
          fallback: { harness: "codex", model: "gpt-6-sol", effort: null, daybreak },
        },
      },
    });

  pick(true);
  mount(true, [
    named("mac", "Vega Studio", ["sessions.suggested-replies", "session.daybreak-choices"]),
    named("attic", "attic-rpi", ["sessions.suggested-replies"]),
    // It writes no replies at all, so it isn't left out of this.
    named("vm", "Linux VM", []),
  ]);

  expect(suggestedReplies().getByTestId("left-out").textContent).toBe(
    "The daemon on attic-rpi can't write replies with Daybreak yet, so it uses Automatic."
  );

  act(() => pick(false));
  expect(suggestedReplies().queryByTestId("left-out")).toBeNull();
});

test("Schedule times follows Suggested replies and states its cost on the picked model", () => {
  settingsStore.setState({
    sessions: {
      ...DEFAULT_SESSION_PREFS,
      scheduleTimeReader: { harness: "claude", model: "claude-haiku-5-5", effort: null },
    },
  });
  mount();

  const titles = screen.getAllByRole("heading").map((h) => h.textContent ?? "");
  const after = titles.findIndex((t) => t.startsWith("Suggested replies")) + 1;
  const reader = within(screen.getByTestId("schedule-time-reader"));

  expect(titles[after]).toStartWith("Schedule times");
  expect(
    reader.getByText(
      "Polaris reads typed times like “every sunday at noon” with one small request on Haiku 5.5. Presets and saved schedules never ask a model."
    )
  ).toBeTruthy();
});
