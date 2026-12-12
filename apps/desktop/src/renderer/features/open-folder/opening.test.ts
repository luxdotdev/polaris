import type { WorkspaceId } from "@polaris/protocol";
import { walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { type OpeningEvent, openingMachine, openingViewOf } from "./opening.ts";

// SAFETY: a branded id in a test fixture.
const APP = "app" as WorkspaceId;

const replies = (token: number): ReadonlyArray<OpeningEvent> => [
  { type: "picked", token, path: "/code/app" },
  { type: "picked", token, path: null },
  { type: "made", token, error: null, init: true },
  { type: "made", token, error: null, init: false },
  { type: "made", token, error: "Exists", init: true },
  { type: "initialized", token, error: null },
  { type: "initialized", token, error: "No first commit" },
  { type: "shown", token, workspaceId: APP, error: null },
  { type: "shown", token, workspaceId: null, error: "Timeout" },
];

const EVENTS: ReadonlyArray<OpeningEvent> = [
  ...[1, 2].flatMap((token) => [
    { type: "pick", token, hostKey: "alpha" } as const,
    { type: "open", token, hostKey: token === 1 ? "alpha" : "beta", path: "/code/app" } as const,
    { type: "create", token, hostKey: "alpha", path: "/code/new" } as const,
    ...replies(token),
  ]),
  { type: "edit" },
  { type: "dismiss" },
];

const walk = walkMachine(openingMachine, { events: EVENTS });

const isReply = (event: OpeningEvent) =>
  event.type === "picked" ||
  event.type === "made" ||
  event.type === "initialized" ||
  event.type === "shown";

const isStart = (
  event: OpeningEvent
): event is Extract<OpeningEvent, { type: "pick" | "open" | "create" }> =>
  event.type === "pick" || event.type === "open" || event.type === "create";

const emittedTypes = (actions: ReadonlyArray<unknown>) =>
  // SAFETY: walkMachine's actions here are all emits, each wrapping the emitted event.
  actions.map((action) => (action as { event: { type: string } }).event.type);

describe("openingMachine graph walk (07-8)", () => {
  test("a reply for any other token changes nothing", () => {
    for (const { state, event, nextState, actions } of walk.edges) {
      if (!isReply(event) || !("token" in event) || event.token === state.context.token) continue;

      expect([nextState.value, nextState.context, actions.length]).toEqual([
        state.value,
        state.context,
        0,
      ]);
    }
  });

  test("while a step is out, no other open, create or pick starts", () => {
    for (const { state, event, nextState } of walk.edges)
      if (state.value !== "idle" && isStart(event)) expect(nextState).toBe(state);
  });

  test("opened leaves exactly on the current shown with a Workspace, for the Host it began on", () => {
    for (const { state, event, actions } of walk.edges) {
      const lands =
        state.value === "opening" &&
        event.type === "shown" &&
        event.token === state.context.token &&
        event.workspaceId !== null;

      expect(emittedTypes(actions).filter((type) => type === "opened").length).toBe(lands ? 1 : 0);

      if (lands)
        expect(actions[0]).toMatchObject({
          event: { hostKey: state.context.hostKey, path: state.context.path, workspaceId: APP },
        });
    }
  });

  test("a git init failure still goes on to open the folder, with a notice", () => {
    for (const { state, event, nextState, actions } of walk.edges) {
      if (state.value !== "initializing" || event.type !== "initialized") continue;

      if (event.token !== state.context.token) continue;

      expect(nextState.value).toBe("opening");
      expect(emittedTypes(actions)).toEqual(event.error === null ? [] : ["noRepository"]);
    }
  });

  test("a dismiss ends any step, and nothing after it is busy or failed", () => {
    for (const { event, nextState } of walk.edges)
      if (event.type === "dismiss")
        expect([nextState.value, nextState.context.token, nextState.context.error]).toEqual([
          "idle",
          0,
          null,
        ]);
  });

  test("an edit clears only the failure", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (event.type !== "edit") continue;

      expect([nextState.value, nextState.context]).toEqual([
        state.value,
        { ...state.context, error: null },
      ]);
    }
  });

  test("a failure shows only on the Host it happened on, and the dialog is busy off idle", () => {
    for (const state of walk.states) {
      const { error } = state.context;

      for (const hostKey of ["alpha", "beta"]) {
        const view = openingViewOf(state, hostKey);

        expect(view.busy).toBe(state.value !== "idle");
        expect(view.error).toBe(error?.hostKey === hostKey ? error.message : null);
      }
    }
  });

  test("every state is reached, and each start from idle goes to its own step for its Host", () => {
    expect(new Set(walk.states.map((state) => state.value))).toEqual(
      new Set(["idle", "picking", "making", "initializing", "opening"])
    );

    const STEP = { pick: "picking", open: "opening", create: "making" } as const;

    for (const { state, event, nextState } of walk.edges) {
      if (state.value !== "idle" || !isStart(event)) continue;

      expect([nextState.value, nextState.context.token, nextState.context.hostKey]).toEqual([
        STEP[event.type],
        event.token,
        event.hostKey,
      ]);
      expect(nextState.context.error).toBeNull();
    }
  });

  const current = walk.edges.filter(
    ({ state, event }) => "token" in event && isReply(event) && event.token === state.context.token
  );

  test("a current pick's answer opens the folder picked, or ends with nothing picked", () => {
    for (const { state, event, nextState } of current)
      if (state.value === "picking" && event.type === "picked")
        expect([nextState.value, nextState.context.path]).toEqual(
          event.path === null ? ["idle", state.context.path] : ["opening", event.path]
        );
  });

  test("a current make goes on to git init where it can, else to open, and fails on an error", () => {
    const NEXT = { init: "initializing", open: "opening" } as const;

    for (const { state, event, nextState } of current)
      if (state.value === "making" && event.type === "made")
        expect(nextState.value).toBe(
          event.error === null ? NEXT[event.init ? "init" : "open"] : "idle"
        );
  });

  test("a failed make or show keeps its message for the Host it was for", () => {
    let failures = 0;

    for (const { state, event, nextState } of walk.edges) {
      if (event.type !== "made" && event.type !== "shown") continue;

      if (event.token !== state.context.token || event.error === null) continue;

      if (event.type === "shown" && event.workspaceId !== null) continue;

      if (state.value !== (event.type === "made" ? "making" : "opening")) continue;

      failures += 1;
      expect([nextState.value, nextState.context.error]).toEqual([
        "idle",
        { hostKey: state.context.hostKey ?? "", message: event.error },
      ]);
    }

    expect(failures).toBeGreaterThan(0);
  });
});
