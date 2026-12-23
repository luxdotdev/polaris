/**
 * Surfaces that ask "what is on stage" read `stageOf`/`viewedOf` (LA-M2): enumerated over the
 * selection's fields, each agrees with the stage both ways.
 */
import "../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "./slots.tsx";
import { SessionId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { forEveryCombination } from "@polaris/view-state/testing";
import { act, cleanup, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { useFinderScope } from "../features/editor-finder/scope.ts";
import { SCHEDULES } from "../features/schedule/data/feed.ts";
import { ScheduleButton } from "../features/schedule/ui/ScheduleButton.tsx";
import { createCommandRegistry } from "../routes/commands.ts";
import { hostModel, hostView } from "../routes/fixtures.testing.ts";
import { createNavigation, disposeNavigations } from "../routes/navigation.testing.ts";
import { Stage, stageOf } from "../routes/stage.ts";
import { AppProvider } from "../shell/hooks.ts";
import { type AppState, initialState } from "../store/store.ts";
import { shownSessionKey, useEditToastInset, useInEdit } from "./Shell.tsx";

afterEach(() => {
  cleanup();
  disposeNavigations();
});

const base = hostModel([{ id: "w", sessions: [{ id: "a", state: "idle" }] }]);

const a = base.sessions.get("a");

if (a === undefined) throw new Error("the fixture has session a");

/** Session a works in its own worktree, so ⌘P's root tells it from the Workspace's folder. */
const model = {
  ...base,
  sessions: new Map([["a", { ...a, session: { ...a.session, cwd: "/code/w/.worktrees/a" } }]]),
};

const host = hostView("local");

const scheduled = { ...host, status: { ...host.status, capabilities: [SCHEDULES] as const } };

const Probe = () => {
  useEditToastInset();

  return (
    <>
      <output data-testid="edit">{String(useInEdit())}</output>
      <output data-testid="root">{useFinderScope()?.root ?? ""}</output>
      <ScheduleButton hostKey="local" workspaceId={a.session.workspaceId} />
    </>
  );
};

const mount = () => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [scheduled],
    hostModels: { local: model },
  }));

  const navigation = createNavigation({ app: store, storage: null });

  navigation.store.setState({
    hostKey: "local",
    workspaceId: a.session.workspaceId,
    sessionId: a.session.id,
  });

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
      <TooltipProvider>
        <Probe />
      </TooltipProvider>
    </AppProvider>
  );

  return navigation;
};

const CHOICES = {
  mode: ["orchestrate", "review", "edit"],
  settings: [null, { section: "hosts", adding: false }],
  pane: ["session", "new-schedule"],
  shared: [null, { hostKey: "local", sessionId: SessionId.make("theirs") }],
} as const;

test("Edit's toast inset, ⌘P's root and the Schedules button follow the stage (LA-M2)", () => {
  const navigation = mount();
  const page = within(document.body);

  forEveryCombination(CHOICES, (choice) => {
    act(() => navigation.store.setState(choice));
    const stage = stageOf(navigation.current());
    const edit = Stage.$is("View")(stage) && stage.mode === "edit";
    const inset = document.documentElement.style.getPropertyValue("--toast-inset-bottom");

    expect(page.getByTestId("edit").textContent).toBe(String(edit));
    expect(inset !== "").toBe(edit);

    expect(page.getByTestId("root").textContent === "/code/w/.worktrees/a").toBe(
      Stage.$is("Session")(stage)
    );

    expect(page.getByRole("button", { name: "Schedules" }).getAttribute("aria-pressed")).toBe(
      String(Stage.$is("NewSchedule")(stage))
    );
  });
});

test("a crashed session pane resets on moving between shared sessions (LA-M2)", () => {
  const shared = (id: string) => Stage.Shared({ hostKey: "local", sessionId: SessionId.make(id) });

  expect(shownSessionKey(shared("one"))).not.toBe(shownSessionKey(shared("two")));
  expect(shownSessionKey(Stage.Review())).toBeNull();
});
