import "../../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../../app/slots.tsx";
import { ConstellationQuestion, LEAD_QUESTION_ATTEMPT_ID, OpenQuestion } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { createStore } from "zustand/vanilla";
import { standInBridge } from "../../features/bridge.ts";
import { emptyConstellations } from "../../features/constellation/model/types.ts";
import { restoreDismissed } from "../../features/needs-you/dismissed.ts";
import { C1, HOSTS, MODELS } from "../../features/sessions/preview/fixtures.ts";
import { createCommandRegistry } from "../../routes/commands.ts";
import { hostModel, hostView, workspaces } from "../../routes/fixtures.testing.ts";
import { createNavigation, disposeNavigations } from "../../routes/navigation.testing.ts";
import type { NavState } from "../../routes/selection.ts";
import { type AppState, type Connection, initialState } from "../../store/store.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { AppProvider } from "../hooks.ts";
import { Sidebar } from "./Sidebar.tsx";

afterEach(() => {
  cleanup();
  restoreDismissed();
  standInBridge(null);
  disposeNavigations();
});

const page = () => within(document.body);

/** The sidebar over `state`, with `nav` chosen before the first render. */
const mount = (state: Partial<AppState>, nav: Partial<NavState> = {}) => {
  installFakeBridge().answerOk("cache.get", []);
  const store = createStore<AppState>(() => ({ ...initialState, ...state }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });

  navigation.store.setState(nav);
  render(
    <AppProvider
      value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
    >
      <TooltipProvider>
        <Sidebar />
      </TooltipProvider>
    </AppProvider>
  );

  return { navigation, store };
};

/** A Lead asks you a question: a Constellation card, and nothing else waiting. */
const leadAsks = () => {
  const question = new OpenQuestion({
    attemptId: LEAD_QUESTION_ATTEMPT_ID,
    question: new ConstellationQuestion({
      id: "q1",
      to: "user",
      text: "Which data format should we use?",
      blocking: true,
    }),
    askedAt: "2026-10-01T12:00:00Z",
    routedTo: "user",
  });

  const view = {
    ...C1,
    constellation: { ...C1.constellation, openQuestions: [question] },
    sequence: 0,
    proposals: [],
    handovers: [],
    digests: [],
    notifications: new Map(),
    progress: new Map(),
    messages: [],
  };

  return {
    hosts: HOSTS,
    hostModels: MODELS,
    constellations: {
      local: { ...emptyConstellations, byId: new Map([[view.constellation.id, view]]) },
    },
  };
};

describe("the Inbox header (LA-H2, NA-H1)", () => {
  test("counts every card the Needs you badge counts, Constellation items included", () => {
    const { navigation } = mount(leadAsks());

    act(() => navigation.actions.showSidebar("needs-you"));

    const badge = Number(
      page()
        .getByRole("radio", { name: /Needs you/ })
        .textContent?.match(/\d+/)?.[0]
    );

    expect(badge).toBeGreaterThan(0);
    expect(page().getByText(`${badge} waiting`)).not.toBeNull();
  });

  test("never offers New session or a Host's state, on either bar, placed or not", () => {
    forEveryCombination(
      {
        topBar: ["workspaces", "machines"],
        workspaces: [0, 2],
        state: ["connected", "offline"],
      } as const,
      ({ topBar, workspaces: count, state }) => {
        const { navigation } = mount({
          hosts: [hostView("local", state)],
          hostModels: { local: hostModel(workspaces("local", count)) },
        });

        try {
          act(() => {
            navigation.store.setState({ topBar });
            navigation.actions.showSidebar("needs-you");
          });

          expect(page().queryByText("Inbox")).not.toBeNull();
          expect(page().queryByRole("button", { name: /New session/ })).toBeNull();
          expect(page().queryByTestId("host-state-note")).toBeNull();
        } finally {
          cleanup();
        }
      }
    );
  });

  test("Sessions keeps New session and the Host's state under the Workspace's header", () => {
    const { navigation } = mount({
      hosts: [hostView("local", "offline")],
      hostModels: { local: hostModel(workspaces("local", 1)) },
    });

    act(() => navigation.actions.showSidebar("sessions"));

    expect(page().queryByRole("button", { name: /New session/ })).not.toBeNull();
    expect(page().queryByTestId("host-state-note")).not.toBeNull();
  });

  test("the machine bar with no Host shows the inbox under Needs you (16-3)", () => {
    mount({}, { topBar: "machines", sidebar: "needs-you" });

    expect(page().queryByText("Inbox")).not.toBeNull();
    expect(page().queryByTestId("needs-you-empty")).not.toBeNull();
  });

  test("Dismiss all empties the inbox the header counts", () => {
    const { navigation } = mount({
      hosts: [hostView("local")],
      hostModels: {
        local: hostModel([{ id: "w", sessions: [{ id: "s", state: "needs-you" }] }]),
      },
    });

    act(() => navigation.actions.showSidebar("needs-you"));
    fireEvent.click(page().getByTestId("dismiss-all"));

    expect(page().queryByText("Nothing waiting")).not.toBeNull();
  });
});

describe("an idle sidebar doesn't wake (LA-M6)", () => {
  const minuteTimers = (run: () => void) => {
    const real = globalThis.setInterval;
    let armed = 0;

    // SAFETY: the stand-in forwards to the real setInterval with the same arguments.
    globalThis.setInterval = ((handler: TimerHandler, ms?: number, ...rest: Array<unknown>) => {
      if (ms === 60_000) armed += 1;

      return real(handler, ms, ...rest);
    }) as typeof setInterval;

    try {
      run();
    } finally {
      globalThis.setInterval = real;
    }

    return armed;
  };

  test.each([
    ["with no Host", {}, "sessions"],
    ["under Needs you", { hosts: [hostView("local")] }, "needs-you"],
  ] as const)("the machine bar arms no minute clock %s", (_, state, sidebar) => {
    const armed = minuteTimers(() => mount(state, { topBar: "machines", sidebar }));

    expect(armed).toBe(0);
  });

  test("under Sessions on a Host it does arm one, for the rows' ages", () => {
    const state = { hosts: [hostView("local")], hostModels: { local: hostModel([{ id: "w" }]) } };

    const armed = minuteTimers(() =>
      mount(state, { topBar: "machines", hostKey: "local", sidebar: "sessions" })
    );

    expect(armed).toBeGreaterThan(0);
  });
});

test("a hidden Workspace whose only ask was dismissed leaves the machine bar's groups, as its chip does (LA-M1)", () => {
  const { navigation } = mount(
    {
      hosts: [hostView("local")],
      hostModels: {
        local: hostModel([
          { id: "shown" },
          { id: "tucked", hidden: true, sessions: [{ id: "s", state: "needs-you" }] },
        ]),
      },
    },
    { topBar: "machines", sidebar: "needs-you", hostKey: "local" }
  );

  fireEvent.click(page().getByTestId("dismiss-all"));
  act(() => navigation.actions.showSidebar("sessions"));

  expect(page().queryByText("shown")).not.toBeNull();
  expect(page().queryByText("tucked")).toBeNull();
});
