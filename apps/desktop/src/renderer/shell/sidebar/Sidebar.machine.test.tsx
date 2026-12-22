/**
 * The machine bar's groups, sections and "Needs you elsewhere" read a session dismissed here as
 * its row does: calm (LA-M3, LA-M4).
 */
import "../../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../../app/slots.tsx";
import { SessionId, WorkspaceId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { standInBridge } from "../../features/bridge.ts";
import { dismiss, restoreDismissed } from "../../features/needs-you/dismissed.ts";
import { buildInbox } from "../../features/needs-you/model/inbox.ts";
import { createCommandRegistry } from "../../routes/commands.ts";
import {
  hostModel,
  hostView,
  type SessionSpec,
  type WorkspaceSpec,
} from "../../routes/fixtures.testing.ts";
import { createNavigation, disposeNavigations } from "../../routes/navigation.testing.ts";
import { type NavState, workspaceKey } from "../../routes/selection.ts";
import type { HostModel } from "../../store/hostModel.ts";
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

/** The machine bar on `local`, with `models` for every Host and `nav` before the first render. */
const mount = (models: Readonly<Record<string, HostModel>>, nav: Partial<NavState> = {}) => {
  installFakeBridge().answerOk("cache.get", []);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: Object.keys(models).map((key) => hostView(key)),
    hostModels: models,
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });

  navigation.store.setState({ topBar: "machines", hostKey: "local", ...nav });
  render(
    <AppProvider
      value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
    >
      <TooltipProvider>
        <Sidebar />
      </TooltipProvider>
    </AppProvider>
  );
};

/** Dismisses every Needs you card across `models`, as "Dismiss all" does. */
const dismissAll = (models: Readonly<Record<string, HostModel>>) => {
  const hosts = Object.keys(models).map((key) => hostView(key));
  const { waiting, also } = buildInbox({ hosts, models, now: 0, answeredHere: new Set() });

  act(() => dismiss([...waiting, ...also]));
};

const failed = (n: number): ReadonlyArray<SessionSpec> =>
  Array.from({ length: n }, (_, i) => ({ id: `f${i}`, state: "failed" as const }));

const one = (spec: WorkspaceSpec) => hostModel([spec]);

/** The session rows' states, in order. */
const states = () =>
  [...document.querySelectorAll("[data-session-row][data-state], [role=button][data-state]")].map(
    (e) => e.getAttribute("data-state")
  );

test("a group's rows and its 'N more' read dismissed sessions calm", () => {
  const model = one({ id: "w", sessions: failed(4) });

  mount({ local: model }, { folded: { [workspaceKey("local", "w")]: false } });
  expect(page().getByText("1 more, Failed")).not.toBeNull();
  expect(states()).toEqual(["failed", "failed", "failed"]);

  dismissAll({ local: model });

  expect(page().getByText("1 more, Idle")).not.toBeNull();
  expect(states()).toEqual(["idle", "idle", "idle"]);
});

test("a group opens on its own only while a row it shows isn't calm or is on stage", () => {
  const model = one({ id: "w", sessions: failed(1) });
  const group = () => page().getByRole("button", { name: /^w/ });

  // Someone's shared session is on stage: yours, still chosen underneath, doesn't hold it open.
  mount(
    { local: model },
    {
      workspaceId: WorkspaceId.make("w"),
      sessionId: SessionId.make("f0"),
      shared: { hostKey: "local", sessionId: SessionId.make("theirs") },
    }
  );
  expect(group().getAttribute("aria-expanded")).toBe("true");

  dismissAll({ local: model });

  expect(group().getAttribute("aria-expanded")).toBe("false");
});

test("Pinned and Reviews read dismissed sessions calm, and a calm review doesn't hold Reviews open", () => {
  const base = one({
    id: "w",
    sessions: [
      { id: "p", state: "failed" },
      { id: "r", state: "needs-you", title: "Reviewer · r" },
    ],
  });

  const pinned = [...base.sessions].map(([id, e]) =>
    id === "p"
      ? ([id, { ...e, session: { ...e.session, pinnedAt: "2026-12-01T00:00:00Z" } }] as const)
      : ([id, e] as const)
  );

  const model = { ...base, sessions: new Map(pinned) };
  const reviews = () => page().getByRole("button", { name: /^Reviews/ });

  mount({ local: model });
  expect(page().getByText("p").closest("[data-state]")?.getAttribute("data-state")).toBe("failed");
  expect(reviews().getAttribute("aria-expanded")).toBe("true");

  dismissAll({ local: model });

  expect(page().getByText("p").closest("[data-state]")?.getAttribute("data-state")).toBe("idle");
  expect(reviews().getAttribute("aria-expanded")).toBe("false");
});

test("Needs you on other hosts leaves out a session dismissed here (kept as is, LA-M4)", () => {
  const devbox = one({ id: "d", sessions: [{ id: "x", state: "needs-you" }] });

  mount({ local: one({ id: "w" }), devbox });
  expect(page().getByText("Needs you on other hosts")).not.toBeNull();

  dismissAll({ devbox });

  expect(page().queryByText("Needs you on other hosts")).toBeNull();
});
