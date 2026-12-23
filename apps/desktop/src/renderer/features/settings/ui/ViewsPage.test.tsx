import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { DEFAULT_VIEWS, setViews } from "../../../../shared/views.ts";
import { installFakeBridge, type FakeBridge } from "../../../test/bridge.testing.ts";
import { polaris, standInBridge } from "../../bridge.ts";
import { connectSettings, settingsStore } from "../store.ts";
import { ViewsPage } from "./ViewsPage.tsx";

let fake: FakeBridge;

let disconnect: () => void;

beforeEach(() => {
  fake = installFakeBridge();
  fake.refuse("settings.get", { code: "Unsupported", message: "not in this test" });
  disconnect = connectSettings(polaris());
  setViews(DEFAULT_VIEWS);
  settingsStore.setState({ views: DEFAULT_VIEWS });
});

afterEach(() => {
  cleanup();
  disconnect();
  standInBridge(null);
  settingsStore.setState(settingsStore.getInitialState(), true);
  setViews(DEFAULT_VIEWS);
});

const page = () => {
  const view = within(render(<ViewsPage />).container);
  const presets = within(view.getByRole("radiogroup", { name: "View preset" }));

  return {
    view,
    preset: (name: string) => presets.getByRole("radio", { name }),
    checked: () =>
      presets
        .getAllByRole("radio")
        .filter((tile) => tile.getAttribute("aria-checked") === "true")
        .map((tile) => tile.getAttribute("aria-label")),
    toggle: (name: string) => view.getByRole("switch", { name }),
  };
};

const savedViews = () => fake.sent("clientSettings.set").filter((input) => input.key === "views");

test("Full-stack is chosen by default, with six of eight views in the title bar", () => {
  const { view, checked, toggle } = page();

  expect(checked()).toEqual(["Full-stack"]);
  expect(view.getByText("6 of 8 in the title bar")).toBeTruthy();
  expect(toggle("Vulnerabilities").getAttribute("aria-checked")).toBe("false");
  // The tools line is the Views card's footer only, not the page's subtitle.
  expect(view.getAllByText(/hidden views stay available to agents/i)).toHaveLength(1);
});

test("Custom is a dashed tile with no radio until a view is edited", () => {
  const { preset, toggle } = page();
  const custom = () => preset("Custom");
  const mark = () => custom().querySelectorAll(".rounded-full.border, .bg-text-strong");

  expect(custom().className).toContain("border-dashed");
  expect(mark()).toHaveLength(0);

  act(() => void fireEvent.click(toggle("Traces")));

  expect(custom().className).not.toContain("border-dashed");
  expect(mark()).toHaveLength(1);
});

test("a preset fills in the views once and saves them as a Client Setting", () => {
  const { preset, checked, toggle } = page();

  act(() => void fireEvent.click(preset("Security")));

  expect(checked()).toEqual(["Security"]);
  expect(toggle("Data").getAttribute("aria-checked")).toBe("false");
  expect(toggle("Exposure").getAttribute("aria-checked")).toBe("true");
  expect(savedViews()).toEqual([
    {
      key: "views",
      value: {
        preset: "security",
        visible: ["orchestrate", "review", "edit", "vulnerabilities", "exposure"],
      },
    },
  ]);
});

test("All-in shows every view, with Exposure last at ⌘8", () => {
  const { view, preset, checked } = page();

  expect(preset("All-in").textContent).toContain("Every view");

  act(() => void fireEvent.click(preset("All-in")));

  expect(checked()).toEqual(["All-in"]);
  expect(view.getByText("8 of 8 in the title bar")).toBeTruthy();
  expect(view.getByText("⌘8").closest("div")?.textContent).toContain("Exposure");
});

test("changing a view selects Custom, names its origin and offers a reset", () => {
  const { view, preset, checked, toggle } = page();

  act(() => void fireEvent.click(preset("Security")));
  act(() => void fireEvent.click(toggle("Traces")));

  expect(checked()).toEqual(["Custom"]);
  expect(view.getByText("From Security, plus Traces")).toBeTruthy();
  // Traces sits fourth in the switch, so it takes ⌘4 and Vulnerabilities moves to ⌘5.
  expect(view.getByText("⌘4").closest("div")?.textContent).toContain("Traces");

  act(() => void fireEvent.click(view.getByRole("button", { name: "Reset to Security" })));

  expect(checked()).toEqual(["Security"]);
  expect(view.queryByRole("button", { name: /Reset to/ })).toBeNull();
});

test("Orchestrator is locked on", () => {
  const { toggle, view } = page();

  expect(toggle("Orchestrator").hasAttribute("disabled")).toBe(true);
  expect(toggle("Orchestrator").getAttribute("aria-checked")).toBe("true");
  expect(view.getByText(/always shown/)).toBeTruthy();
});

test("a hidden view has no shortcut", () => {
  const { preset, view } = page();

  act(() => void fireEvent.click(preset("Minimal")));

  expect(view.getByText("⌘2").closest("div")?.textContent).toContain("Editor");
  expect(view.getAllByLabelText("No shortcut")).toHaveLength(6);
});
