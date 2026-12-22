import "../../test/dom.testing.ts";
import { dismissToast, Toaster } from "@polaris/ui";
import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { act, cleanup, render, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { EventFromLogic } from "xstate";
import {
  ForkAbility,
  forkAbilityOf,
  forkRefusal,
  forkRequestMachine,
  forkRequests,
  requestFork,
  useForkRequest,
} from "./forkRequest.ts";
import { uiKey } from "./state.ts";

type ForkEvent = EventFromLogic<typeof forkRequestMachine>;

const A = uiKey("local", "session-a");

const B = uiKey("local", "session-b");

const EVENTS: ReadonlyArray<ForkEvent> = [A, B].flatMap((key) => [
  { type: "request", key },
  { type: "answered", key },
  { type: "left", key },
]);

const walk = walkMachine(forkRequestMachine, { events: EVENTS });

test("a request is pending for exactly one session, and only its own answer or leave ends it", () => {
  expect(walk.states.map((s) => `${String(s.value)}:${s.context.key}`).toSorted()).toEqual([
    "none:null",
    `requested:${A}`,
    `requested:${B}`,
  ]);

  for (const { state, event, nextState } of walk.edges) {
    if (event.type === "request") {
      expect([nextState.value, nextState.context.key]).toEqual(["requested", event.key]);
      continue;
    }

    if (state.context.key === event.key) expect(nextState.value).toBe("none");
    else expect(nextState).toBe(state);
  }
});

const can = {
  loaded: true,
  gone: null,
  harness: "claude",
  rawHarness: "claude",
  finished: true,
  capable: true,
};

test("Fork opens exactly when the session is in, its Host forks, its Harness is known and a Turn finished", () => {
  forEveryCombination(
    {
      loaded: [false, true],
      gone: [null, "Build box is offline"],
      harness: [null, "claude"],
      finished: [false, true],
      capable: [false, true],
    },
    (input) => {
      const ability = forkAbilityOf({ ...input, rawHarness: "mystery" });
      const all = input.loaded && input.harness !== null && input.finished && input.capable;

      expect(ForkAbility.$is("Can")(ability)).toBe(all);
      // A request waits only for a session that may still load; every other answer is at once.
      expect(ForkAbility.$is("Loading")(ability)).toBe(!input.loaded && input.gone === null);
      expect(forkRefusal(ability) !== null).toBe(input.loaded ? !all : input.gone !== null);

      if (!input.loaded && input.gone !== null) expect(forkRefusal(ability)).toBe(input.gone);
      // Each reason is its own: an unsupported Host, an unknown Harness, no finished Turn.
      expect(ForkAbility.$is("Unsupported")(ability)).toBe(input.loaded && !input.capable);
      expect(ForkAbility.$is("UnknownHarness")(ability)).toBe(
        input.loaded && input.capable && input.harness === null
      );
      expect(ForkAbility.$is("NoFinishedTurn")(ability)).toBe(
        input.loaded && input.capable && input.harness !== null && !input.finished
      );
    }
  );
});

const Probe = ({ id, ability, opened }: { id: string; ability: ForkAbility; opened: string[] }) => {
  useForkRequest(id, ability, () => opened.push(id));

  return null;
};

const loading = forkAbilityOf({ ...can, loaded: false });

const working = forkAbilityOf({ ...can, finished: false });

const ready = forkAbilityOf(can);

beforeEach(() => void render(<Toaster />));

afterEach(() => {
  dismissToast();
  cleanup();
  forkRequests.clear();
});

test("traced: Fork… while the only Turn runs says why at once, and the Turn ending opens nothing", async () => {
  const opened: string[] = [];
  const view = render(<Probe id={A} ability={working} opened={opened} />);

  await act(async () => requestFork("local", "session-a"));
  expect(await within(document.body).findByText(forkRefusal(working) ?? "")).not.toBeNull();

  view.rerender(<Probe id={A} ability={ready} opened={opened} />);
  expect(opened).toEqual([]);
  expect(forkRequests.get("fork").value).toBe("none");
});

test("a request waits for its session to load, then opens the dialog once", async () => {
  const opened: string[] = [];
  const view = render(<Probe id={A} ability={loading} opened={opened} />);

  await act(async () => requestFork("local", "session-a"));
  expect(opened).toEqual([]);
  view.rerender(<Probe id={A} ability={ready} opened={opened} />);
  view.rerender(<Probe id={A} ability={ready} opened={opened} />);

  expect(opened).toEqual([A]);
});

test("leaving a session before it loaded drops its request, so showing it later opens nothing", async () => {
  const opened: string[] = [];
  const view = render(<Probe id={A} ability={loading} opened={opened} />);

  await act(async () => requestFork("local", "session-a"));
  view.rerender(<Probe id={B} ability={ready} opened={opened} />);
  view.rerender(<Probe id={A} ability={ready} opened={opened} />);

  expect(opened).toEqual([]);
});

test("a request for a session whose Host is away says so at once, and nothing opens when it returns", async () => {
  const opened: string[] = [];
  const away = forkAbilityOf({ ...can, loaded: false, gone: "Build box is offline" });
  const view = render(<Probe id={A} ability={away} opened={opened} />);

  await act(async () => requestFork("local", "session-a"));
  expect(await within(document.body).findByText("Build box is offline")).not.toBeNull();

  view.rerender(<Probe id={A} ability={ready} opened={opened} />);
  expect(opened).toEqual([]);
});

test("under StrictMode a request survives the double mount and opens the dialog once", async () => {
  const opened: string[] = [];

  await act(async () => requestFork("local", "session-a"));

  const view = render(
    <StrictMode>
      <Probe id={A} ability={loading} opened={opened} />
    </StrictMode>
  );

  expect(forkRequests.get("fork").context.key).toBe(A);
  view.rerender(
    <StrictMode>
      <Probe id={A} ability={ready} opened={opened} />
    </StrictMode>
  );

  expect(opened).toEqual([A]);
});

test("under StrictMode a session already in answers its request once", async () => {
  const opened: string[] = [];

  await act(async () => requestFork("local", "session-a"));
  render(
    <StrictMode>
      <Probe id={A} ability={ready} opened={opened} />
    </StrictMode>
  );

  expect(opened).toEqual([A]);
});

test("Fork… on B after A replaces A's request: only B's view opens", async () => {
  const opened: string[] = [];

  await act(async () => {
    requestFork("local", "session-a");
    requestFork("local", "session-b");
  });
  render(
    <>
      <Probe id={A} ability={ready} opened={opened} />
      <Probe id={B} ability={ready} opened={opened} />
    </>
  );

  expect(opened).toEqual([B]);
});
