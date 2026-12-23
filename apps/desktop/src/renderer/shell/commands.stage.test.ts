import "../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../app/slots.tsx";
import { SessionId, WorkspaceId } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { VIEW_IDS } from "../../shared/views.ts";
import { hostModel, hostView } from "../routes/fixtures.testing.ts";
import { createNavigation, disposeNavigations } from "../routes/navigation.testing.ts";
import { Stage, stageOf } from "../routes/stage.ts";
import { approval } from "../store/fixtures.testing.ts";
import type { HostModel } from "../store/hostModel.ts";
import { type AppState, initialState } from "../store/store.ts";
import { shellCommands, shellContext } from "./commands.ts";

afterEach(disposeNavigations);

globalThis.requestAnimationFrame ??= () => 0;

/** A Host whose one session waits on an approval, so every session command has a target. */
const asking = (id: string): HostModel => {
  const model = hostModel([{ id: "w", sessions: [{ id, state: "working" }] }, { id: "empty" }]);
  const entry = model.sessions.get(SessionId.make(id));

  if (entry === undefined) throw new Error("fixture has no session");

  return {
    ...model,
    sessions: new Map([[entry.session.id, { ...entry, pendingApprovals: [approval] }]]),
  };
};

/** `hosts: false` mounts with no Host at all, the Setup stage's own case. */
const mount = (hosts = true) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: hosts ? [hostView("local")] : [],
    sharedHosts: [{ ...hostView("shared:friend"), shared: true }],
    hostModels: { local: asking("mine"), "shared:friend": asking("theirs") },
  }));

  const connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });

  navigation.actions.selectSession({ hostKey: "local", sessionId: SessionId.make("mine") });

  return {
    store,
    navigation,
    commands: shellCommands({ connection, navigation, dark: () => false }),
    context: shellContext({ connection, navigation }),
  };
};

const SESSION_COMMANDS = [
  "session.archive",
  "session.interrupt",
  "approval.approve",
  "approval.deny",
  "view.output",
] as const;

const DOMAINS = {
  mode: VIEW_IDS,
  settings: [null, { section: "hosts", adding: false }],
  pane: ["session", "new-session", "new-schedule"],
  shared: [null, { hostKey: "shared:friend", sessionId: SessionId.make("theirs") }],
  workspaceId: [WorkspaceId.make("w"), WorkspaceId.make("empty")],
  sessionId: [SessionId.make("mine"), null],
} as const;

describe("shell commands reach only the session on stage (LA-H1)", () => {
  test("a session or approval command is enabled exactly when your own session is on stage", () => {
    const reached = new Set<string>();

    forEveryCombination({ ...DOMAINS, hosts: [true, false] }, ({ hosts, ...choice }) => {
      const { navigation, commands } = mount(hosts);

      navigation.store.setState(choice);
      const stage = stageOf(navigation.current());
      const own = Stage.$is("Session")(stage);

      reached.add(stage._tag);

      for (const id of SESSION_COMMANDS) {
        expect([id, commands[id]?.enabled?.() ?? true]).toEqual([id, own]);
      }

      navigation.dispose();
    });

    // Every Stage is reached, so "exactly on Session" is checked against each of the others.
    expect([...reached].toSorted()).toEqual([
      "NewSchedule",
      "NewSession",
      "NoSession",
      "Review",
      "Session",
      "Settings",
      "Setup",
      "Shared",
      "View",
    ]);
  });

  test("an archived session on stage offers no Archive", () => {
    const { navigation, commands, store } = mount();
    const archived = hostModel([{ id: "w", sessions: [{ id: "old", state: "archived" }] }]);

    store.setState({ hostModels: { local: archived } });
    navigation.actions.selectSession({ hostKey: "local", sessionId: SessionId.make("old") });

    expect(navigation.current().sessionId).toBe(SessionId.make("old"));
    expect(commands["session.archive"]?.enabled?.()).toBe(false);
    expect(commands["view.output"]?.enabled?.()).toBe(true);
  });

  test("a mode's commands are on exactly while that mode's view is the stage", () => {
    const { navigation, context } = mount();

    forEveryCombination(DOMAINS, (choice) => {
      navigation.store.setState(choice);
      const stage = stageOf(navigation.current());
      const keys = context().keys ?? [];

      for (const mode of ["edit", "data", "traces", "requests"] as const) {
        const shown = Stage.$is("View")(stage) && stage.mode === mode;

        expect([mode, keys.includes(`mode.${mode}`)]).toEqual([mode, shown]);
      }
    });
  });
});
