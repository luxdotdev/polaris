/** Archived sessions on stage (ENG-838): chosen while archived opens; archived while open moves on. */
import { afterEach, expect, test } from "bun:test";
import { SessionId, type SessionState } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import { type AppState, initialState } from "../store/store.ts";
import { hostModel, hostView } from "./fixtures.testing.ts";
import { createNavigation, disposeNavigations } from "./navigation.testing.ts";

afterEach(disposeNavigations);

type States = Readonly<Record<string, SessionState>>;

const models = (states: States) => ({
  local: hostModel([
    { id: "w", sessions: Object.entries(states).map(([id, state]) => ({ id, state })) },
  ]),
});

const setup = (states: States) => {
  const app = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView("local")],
    hostModels: models(states),
  }));

  const nav = createNavigation({ app, storage: null });

  return {
    list: (next: States) => app.setState({ hostModels: models(next) }),
    open: (id: string) =>
      nav.actions.selectSession({ hostKey: "local", sessionId: SessionId.make(id) }),
    shown: () => String(nav.current().sessionId),
  };
};

test("choosing an archived session opens it", () => {
  const { open, shown } = setup({ live: "idle", old: "archived" });

  open("old");
  expect(shown()).toBe("old");
});

test("archiving the open session moves on; Undo brings it back; its row opens it read-only", () => {
  const { list, open, shown } = setup({ live: "idle", mine: "idle" });

  open("mine");
  list({ live: "idle", mine: "archived" });
  expect(shown()).toBe("live");

  list({ live: "idle", mine: "idle" });
  expect(shown()).toBe("mine");

  list({ live: "idle", mine: "archived" });
  open("mine");
  expect(shown()).toBe("mine");
});

test("one unarchived while it is read stays open, and archiving it again moves on", () => {
  const { list, open, shown } = setup({ live: "idle", old: "archived" });

  open("old");
  list({ live: "idle", old: "dormant" });
  expect(shown()).toBe("old");

  list({ live: "idle", old: "archived" });
  expect(shown()).toBe("live");
});

test("a link to a session its Host lists later opens it, archived or not", () => {
  const { list, open, shown } = setup({ live: "idle" });

  open("late");
  list({ live: "idle", late: "archived" });
  expect(shown()).toBe("late");
});
