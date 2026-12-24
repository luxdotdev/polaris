import "../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../app/slots.tsx";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../routes/commands.ts";
import { hostModel, hostView, workspaces } from "../routes/fixtures.testing.ts";
import { createNavigation, disposeNavigations } from "../routes/navigation.testing.ts";
import { Stage, stageOf } from "../routes/stage.ts";
import { forEveryCombination } from "@polaris/view-state/testing";
import { type AppState, type Connection, initialState } from "../store/store.ts";
import { applyPreset, DEFAULT_VIEWS } from "../../shared/views.ts";
import { saveViews } from "../features/settings/index.ts";
import { standInBridge } from "../features/bridge.ts";
import { actAs, CLIENTS } from "../test/client.testing.ts";
import { TitleBar } from "./TitleBar.tsx";
import { shellCommands } from "./commands.ts";
import { AppProvider } from "./hooks.ts";
import { closeFeedback } from "../feedback/index.ts";

afterEach(() => {
  cleanup();
  disposeNavigations();
});

const page = () => within(document.body);

/** The real title bar, with the shell's commands behind ⌘1–5. */
const mount = (state: Partial<AppState> = {}) => {
  const store = createStore<AppState>(() => ({ ...initialState, ...state }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });
  const commands = createCommandRegistry({ platform: "mac" });

  commands.register(shellCommands({ connection, navigation, dark: () => false }));
  render(
    <AppProvider value={{ connection, navigation, commands }}>
      <TooltipProvider>
        <TitleBar />
      </TooltipProvider>
    </AppProvider>
  );

  return { navigation, commands };
};

const tabs = () => page().getAllByRole("radio");

const selected = () =>
  tabs()
    .filter((tab) => tab.getAttribute("aria-checked") === "true")
    .map((tab) => tab.textContent);

test("with Settings open no mode is selected, and every tab stays enabled", () => {
  const { navigation } = mount();

  act(() => navigation.actions.setMode("review"));
  act(() => navigation.actions.openSettings());

  expect(selected()).toEqual([]);
  expect(tabs().every((tab) => !tab.hasAttribute("disabled"))).toBe(true);
});

test("⌘2 from Settings closes it and selects Review", () => {
  const { navigation, commands } = mount();

  act(() => navigation.actions.openSettings());
  act(() => {
    commands.handleKey({
      code: "Digit2",
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      typing: false,
    });
  });

  expect(navigation.store.getState().settings).toBeNull();
  expect(selected()).toEqual(["Review"]);
});

test("clicking the mode underneath Settings leaves Settings for it", () => {
  const { navigation } = mount();

  act(() => navigation.actions.openSettings());
  act(() => {
    fireEvent.click(page().getByRole("radio", { name: "Orchestrate" }));
  });

  expect(navigation.store.getState().settings).toBeNull();
  expect(selected()).toEqual(["Orchestrate"]);
});

const press = (commands: ReturnType<typeof mount>["commands"], code: string) =>
  act(() => {
    commands.handleKey({
      code,
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      typing: false,
    });
  });

/** One connected Host whose Daemon says `capabilities`, with a Workspace selected on it. */
const onHost = (capabilities: ReadonlyArray<"traces">) => {
  const host = hostView("local");

  const mounted = mount({
    hosts: [{ ...host, label: "Vega Studio", status: { ...host.status, capabilities } }],
    hostModels: { local: hostModel(workspaces("local", 1)) },
  });

  act(() => mounted.navigation.actions.selectShortcut(1));

  return mounted;
};

const tracesTab = () => page().getByRole("radio", { name: "Traces" });

test("without the traces capability, Traces is disabled with its reason and ⌘5 stays put", () => {
  const { navigation, commands } = onHost([]);

  expect(tracesTab().hasAttribute("disabled")).toBe(true);
  expect(tracesTab().querySelector("[title]")?.getAttribute("title")).toBe(
    "Traces need a newer daemon on Vega Studio"
  );
  press(commands, "Digit5");
  expect(navigation.current().mode).toBe("orchestrate");
});

test("with the traces capability, ⌘5 opens Traces", () => {
  const { commands } = onHost(["traces"]);

  expect(tracesTab().hasAttribute("disabled")).toBe(false);
  press(commands, "Digit5");
  expect(selected()).toEqual(["Traces"]);
});

describe("views (Settings → Views)", () => {
  afterEach(() => {
    act(() => void saveViews(DEFAULT_VIEWS));
  });

  const press = (digit: number) => ({
    code: `Digit${digit}`,
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    typing: false,
  });

  test("the switch holds the preset's views, numbered ⌘1–⌘n by position", () => {
    const { navigation, commands } = mount();

    act(() => void saveViews(applyPreset("security")));

    expect(tabs().map((tab) => tab.textContent)).toEqual([
      "Orchestrate",
      "Review",
      "Edit",
      "Vulnerabilities",
      "Exposure",
    ]);
    act(() => void commands.handleKey(press(4)));
    expect(navigation.store.getState().mode).toBe("vulnerabilities");
    act(() => void commands.handleKey(press(6)));
    expect(navigation.store.getState().mode).toBe("vulnerabilities");
  });

  describe.each(CLIENTS)("in the %s, All-in", (client) => {
    afterEach(() => standInBridge(null));

    test("shows only the views this Client offers, and their commands open nothing else", () => {
      const web = client === "Web App";

      actAs(client);
      const { navigation, commands } = onHost(["traces"]);

      act(() => void saveViews(applyPreset("all-in")));
      expect(tabs().map((tab) => tab.textContent)).toEqual(
        web
          ? ["Orchestrate", "Review"]
          : [
              "Orchestrate",
              "Review",
              "Edit",
              "Data",
              "Traces",
              "Requests",
              "Vulnerabilities",
              "Exposure",
            ]
      );

      for (const view of ["data", "traces", "requests", "vulnerabilities", "exposure"] as const) {
        act(() => void commands.run(`view.${view}`));
        expect(navigation.store.getState().mode).toBe(web ? "orchestrate" : view);
      }
    });
  });

  test("the palette still opens a hidden view, dashed at the end until the user leaves it", () => {
    const { navigation, commands } = mount();

    act(() => void saveViews(applyPreset("minimal")));
    act(() => void commands.run("view.traces"));

    expect(navigation.store.getState().mode).toBe("traces");
    expect(tabs().map((tab) => tab.textContent)).toEqual(["Orchestrate", "Edit", "Traces"]);
    expect(selected()).toEqual(["Traces"]);
    expect(tabs().at(-1)?.className).toContain("border-dashed");

    act(() => void commands.handleKey(press(2)));

    expect(tabs().map((tab) => tab.textContent)).toEqual(["Orchestrate", "Edit"]);
  });
});

describe("Send feedback", () => {
  const controls = () =>
    page()
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent?.trim())
      .filter(
        (name) => name !== undefined && /Go anywhere|Jump|Send feedback|New session/.test(name)
      );

  test.each(["orchestrate", "review", "edit"] as const)(
    "in %s it sits after Go anywhere and before New session, if shown",
    (mode) => {
      const { navigation } = mount();

      act(() => navigation.actions.setMode(mode));
      const names = controls();
      const at = names.indexOf("Send feedback");

      expect(at).toBeGreaterThan(0);
      expect(names.slice(at + 1)).toEqual(mode === "review" ? [] : ["New session"]);
    }
  );

  test("⌥⌘/ opens the dialog", () => {
    const { commands } = mount();

    act(() => {
      commands.handleKey({
        code: "Slash",
        metaKey: true,
        ctrlKey: false,
        altKey: true,
        shiftKey: false,
        typing: false,
      });
    });

    expect(
      page().getByRole("button", { name: "Send feedback" }).getAttribute("aria-expanded")
    ).toBe("true");
    act(() => closeFeedback());
  });
});

test("New session shows exactly when Review isn't the stage, Settings over Review included (LA-M2)", () => {
  const { navigation } = mount({
    hosts: [hostView("local")],
    hostModels: { local: hostModel(workspaces("local", 1)) },
  });

  forEveryCombination(
    {
      mode: ["orchestrate", "review", "edit"],
      settings: [null, { section: "hosts", adding: false }],
    } as const,
    (choice) => {
      act(() => navigation.store.setState(choice));
      const review = Stage.$is("Review")(stageOf(navigation.current()));

      expect(page().queryByRole("button", { name: "New session" }) === null).toBe(review);
    }
  );
});
