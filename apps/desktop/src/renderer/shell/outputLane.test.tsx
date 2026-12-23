/** Output in a narrow window (ENG-1287): a strip, then an overlay only the user opens. */
import "../test/dom.testing.ts";
import { SessionId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { standInBridge } from "../features/bridge.ts";
import { offerOutput, showOutput } from "../features/session/index.ts";
import { createOnboarding, OnboardingProvider } from "../features/onboarding/index.ts";
import { createCommandRegistry } from "../routes/commands.ts";
import { hostModel, hostView } from "../routes/fixtures.testing.ts";
import { createNavigation } from "../routes/navigation.ts";
import { type AppState, type Connection, initialState } from "../store/store.ts";
import { installFakeBridge } from "../test/bridge.testing.ts";
import { polaris } from "../features/bridge.ts";
import { REVEAL_APPROVAL } from "./approvalInView.ts";
import { Columns } from "./Columns.tsx";
import { AppProvider } from "./hooks.ts";

const WIDE = 1200;

const NARROW = 480;

let width = WIDE;

const observers = new Set<() => void>();

const realRect = Object.getOwnPropertyDescriptor(Element.prototype, "getBoundingClientRect");

const realObserver = globalThis.ResizeObserver;

beforeAll(() => {
  // happy-dom has no layout: every element is as wide as the lane the test sets.
  Object.defineProperty(Element.prototype, "getBoundingClientRect", {
    configurable: true,
    writable: true,
    value: () => new DOMRect(0, 0, width, 600),
  });
  globalThis.ResizeObserver = class {
    private readonly run: () => void;
    constructor(callback: ResizeObserverCallback) {
      this.run = () => callback([], this);
    }
    observe() {
      observers.add(this.run);
    }
    unobserve() {
      observers.delete(this.run);
    }
    disconnect() {
      observers.delete(this.run);
    }
  };
});

afterAll(() => {
  globalThis.ResizeObserver = realObserver;

  if (realRect !== undefined)
    Object.defineProperty(Element.prototype, "getBoundingClientRect", realRect);
});

const resize = (next: number) =>
  act(async () => {
    width = next;

    for (const run of observers) run();
  });

let sessions = 0;

const mount = async (at: number) => {
  width = at;
  sessions += 1;
  const id = SessionId.make(`lane-${sessions}`);
  const place = { hostKey: "local", workspaceId: "app" };

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView("local")],
    hostModels: { local: hostModel([{ id: "app", sessions: [{ id, state: "idle" }] }]) },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });

  navigation.actions.selectSession({ hostKey: "local", sessionId: id });

  const view = render(
    <AppProvider
      value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
    >
      <OnboardingProvider value={createOnboarding({ api: polaris(), store })}>
        <TooltipProvider>
          <Columns />
        </TooltipProvider>
      </OnboardingProvider>
    </AppProvider>
  );

  await act(async () => undefined);

  return {
    view,
    offer: () => act(async () => offerOutput("local", id)),
    show: () => act(async () => showOutput(place, id)),
    intent: () => view.getByRole("region", { name: "Intent", hidden: true }),
    /** How Output shows now. */
    output: () => {
      const panel = view.queryByTestId("output-panel");

      if (panel !== null) return panel.hasAttribute("data-over") ? "overlay" : "column";

      return view.queryByTestId("output-strip") === null ? "rail" : "strip";
    },
  };
};

beforeEach(() => {
  const fake = installFakeBridge();

  fake.refuse("settings.get", { code: "Unsupported", message: "not in this test" });
  fake.refuse("onboarding.found", { code: "Unsupported", message: "not in this test" });
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

test("a window resized across the breakpoint keeps the open panel, and Intent works only beside it", async () => {
  const lane = await mount(WIDE);

  await lane.show();
  expect(lane.output()).toBe("column");
  expect(lane.intent().hasAttribute("inert")).toBe(false);
  const panel = lane.view.getByTestId("output-panel");

  await resize(NARROW);
  expect(lane.output()).toBe("overlay");
  expect(lane.intent().hasAttribute("inert")).toBe(true);
  expect(lane.view.getByTestId("output-panel")).toBe(panel);

  await resize(WIDE);
  expect(lane.output()).toBe("column");
  expect(lane.view.getByTestId("output-panel")).toBe(panel);
});

test("an offer opens the column but never the overlay; the strip does", async () => {
  const wide = await mount(WIDE);

  await wide.offer();
  expect(wide.output()).toBe("column");
  cleanup();

  const narrow = await mount(NARROW);

  await narrow.offer();
  expect(narrow.output()).toBe("strip");
  await act(async () => fireEvent.click(narrow.view.getByRole("button", { name: "Show output" })));
  expect(narrow.output()).toBe("overlay");
});

test("an offer refused while narrow opens once the window is wide", async () => {
  const lane = await mount(NARROW);

  await lane.offer();
  await resize(WIDE);
  expect(lane.output()).toBe("rail");
  await lane.offer();
  expect(lane.output()).toBe("column");
});

test("Escape closes the overlay and focus returns to the strip, but a field keeps its Escape", async () => {
  const lane = await mount(NARROW);

  await lane.show();
  const panel = lane.view.getByTestId("output-panel");

  expect(document.activeElement).toBe(panel);

  const field = document.createElement("textarea");

  panel.append(field);
  await act(async () => fireEvent.keyDown(field, { key: "Escape" }));
  expect(lane.output()).toBe("overlay");

  await act(async () => fireEvent.keyDown(panel, { key: "Escape" }));
  expect(lane.output()).toBe("strip");
  expect(document.activeElement).toBe(lane.view.getByTestId("output-strip"));
});

test("closing the overlay gives focus back to where it was in the conversation", async () => {
  const lane = await mount(NARROW);
  const field = document.createElement("textarea");

  lane.intent().append(field);
  field.focus();
  await lane.show();
  expect(document.activeElement).toBe(lane.view.getByTestId("output-panel"));
  await act(async () => fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
  expect(document.activeElement).toBe(field);
});

test("Escape leaves the column open", async () => {
  const lane = await mount(WIDE);

  await lane.show();
  await act(async () =>
    fireEvent.keyDown(lane.view.getByTestId("output-panel"), { key: "Escape" })
  );
  expect(lane.output()).toBe("column");
});

test("a click on what it covers closes the overlay", async () => {
  const lane = await mount(NARROW);

  await lane.show();
  await act(async () => fireEvent.click(lane.view.getByTestId("output-scrim")));
  expect(lane.output()).toBe("strip");
});

test("an approval revealed under the overlay can take focus at once", async () => {
  const lane = await mount(NARROW);

  await lane.show();
  act(() => {
    lane.intent().dispatchEvent(new Event(REVEAL_APPROVAL, { bubbles: true, cancelable: true }));
    // revealApproval focuses the card right after the event.
    expect(lane.intent().hasAttribute("inert")).toBe(false);
  });
  expect(lane.output()).toBe("strip");
});
