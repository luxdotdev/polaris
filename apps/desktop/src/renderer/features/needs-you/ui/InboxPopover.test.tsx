import "../../../test/dom.testing.ts";
import { ConstellationQuestion, OpenQuestion } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { TitleBar } from "../../../shell/TitleBar.tsx";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { emptyConstellations } from "../../constellation/model/types.ts";
import { HOSTS as ORCHESTRATE_HOSTS, withSetupFailure } from "../../sessions/preview/fixtures.ts";
import { HOSTS, MODELS } from "../preview/fixtures.ts";

afterEach(cleanup);

// Bound per call: `screen` binds to the document at import, before the DOM preload runs.
const page = () => within(document.body);

/** The real title bar over the preview's inbox: an approval, a question and three others. */
const mount = (state: Partial<AppState> = { hosts: HOSTS, hostModels: MODELS }) => {
  const store = createStore<AppState>(() => ({ ...initialState, ...state }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });
  const commands = createCommandRegistry({ platform: "mac" });

  render(
    <AppProvider value={{ connection, navigation, commands }}>
      <TooltipProvider>
        <TitleBar />
      </TooltipProvider>
    </AppProvider>
  );

  return navigation;
};

const press = (key: string) =>
  act(() => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key });
  });

const openByKeyboard = () => {
  const trigger = page().getByTestId("needs-you-trigger");

  act(() => trigger.focus());
  press("Enter");

  return trigger;
};

const rowOf = (el: Element | null) => el?.closest("[data-row]")?.textContent ?? "";

test("clicking the badge opens the inbox without switching modes", () => {
  const navigation = mount();

  act(() => navigation.actions.setMode("review"));
  act(() => {
    fireEvent.click(page().getByTestId("needs-you-trigger"));
  });

  expect(page().getByTestId("needs-you-inbox").textContent).toContain("Needs you");
  expect(navigation.store.getState().mode).toBe("review");
});

test("the arrows reach every item in the inbox and each item's actions", () => {
  mount();
  openByKeyboard();
  const rows = page().getByTestId("needs-you-inbox").querySelectorAll("[data-row]");
  const visited = [rowOf(document.activeElement)];

  for (let i = 1; i < rows.length; i++) {
    press("ArrowDown");
    visited.push(rowOf(document.activeElement));
  }

  expect(visited).toEqual([...rows].map((row) => row.textContent ?? ""));

  // Back to the approval, then across to its Deny.
  for (let i = 1; i < rows.length; i++) press("ArrowUp");
  expect(document.activeElement?.textContent).toBe("Open session");
  press("ArrowRight");
  expect(document.activeElement?.textContent).toBe("Deny");
});

test("Escape closes the inbox and returns focus to the badge", async () => {
  mount();
  const trigger = openByKeyboard();

  expect(page().getByTestId("needs-you-inbox").contains(document.activeElement)).toBe(true);
  press("Escape");
  // The focus scope hands focus back in a task of its own.
  await waitFor(() => expect(document.activeElement === trigger).toBe(true), { timeout: 10_000 });

  expect(page().queryByTestId("needs-you-inbox")).toBeNull();
});

test("07-5: the badge counts exactly the rows the popover it opens lists", () => {
  mount();
  const badge = page().getByLabelText(/need you$/);
  const counted = Number(badge.textContent);

  openByKeyboard();
  const rows = page().getByTestId("needs-you-inbox").querySelectorAll("[data-row]");

  expect(rows.length).toBeGreaterThan(0);
  expect(counted).toBe(rows.length);
});

/** C1 with B1 asking twice: four Constellation cards on three sessions, B6's also its own row. */
const constellationState = (): Partial<AppState> => {
  const { models, view } = withSetupFailure();
  const [asked] = view.constellation.openQuestions;

  if (asked === undefined) throw new Error("C1 has B1's question");

  const again = new OpenQuestion({
    attemptId: asked.attemptId,
    askedAt: asked.askedAt,
    routedTo: asked.routedTo,
    question: new ConstellationQuestion({
      id: "q-b1-second",
      to: asked.question.to,
      text: "Should the bench run on the Pi too?",
      blocking: asked.question.blocking,
    }),
  });

  const twice = {
    ...view,
    constellation: { ...view.constellation, openQuestions: [asked, again] },
    sequence: 0,
    proposals: [],
    handovers: [],
    digests: [],
    notifications: new Map(),
    progress: new Map(),
    messages: [],
  };

  return {
    hosts: ORCHESTRATE_HOSTS,
    hostModels: models,
    constellations: {
      local: { ...emptyConstellations, byId: new Map([[twice.constellation.id, twice]]) },
    },
  };
};

test("07-5: with Constellation cards, the badge counts each card once, as the popover lists them", () => {
  mount(constellationState());
  const counted = Number(page().getByLabelText(/need you$/).textContent);

  openByKeyboard();
  const inbox = page().getByTestId("needs-you-inbox");
  const rows = [...inbox.querySelectorAll("[data-row]")].map((r) => r.textContent ?? "");

  expect(counted).toBe(rows.length);
  // Both of B1's questions, and B6 once: under its Lead, not again as a session of its own.
  expect(rows.filter((r) => r.includes("May two leads overlap"))).toHaveLength(1);
  expect(rows.filter((r) => r.includes("Should the bench run on the Pi too?"))).toHaveLength(1);
  expect(rows.filter((r) => r.includes("B6"))).toHaveLength(1);
});
