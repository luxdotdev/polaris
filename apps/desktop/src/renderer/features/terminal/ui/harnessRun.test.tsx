import "../../../test/dom.testing.ts";
import { cleanup, render, within } from "@testing-library/react";
import { TerminalId } from "@polaris/protocol";
import { renderEach, walkMachine } from "@polaris/view-state/testing";
import { TooltipProvider } from "@polaris/ui";
import { afterEach, expect, test } from "bun:test";
import { HarnessTerminalView, HOST_LOST, WAITING_FOR_HOST } from "./HarnessTerminal.tsx";
import { harnessRunMachine } from "./harnessRun.ts";

afterEach(cleanup);

const T1 = TerminalId.make("t1");

const T2 = TerminalId.make("t2");

const EVENTS = [
  { type: "home", clicked: true },
  { type: "home", clicked: false },
  { type: "away" },
  { type: "opened", run: 1, terminalId: T1 },
  { type: "opened", run: 2, terminalId: T2 },
  { type: "openFailed", run: 1, message: "No shell" },
  { type: "openFailed", run: 2, message: "No shell" },
  { type: "status", terminalId: T1, status: { kind: "exited", code: 0 } },
  { type: "status", terminalId: T2, status: { kind: "exited", code: 1 } },
  { type: "status", terminalId: T1, status: { kind: "failed", message: "Lost" } },
  { type: "status", terminalId: T1, status: { kind: "live" } },
  { type: "runAgain" },
] as const;

const walk = walkMachine(harnessRunMachine, {
  events: [...EVENTS],
  // Runs past the third repeat the second's states.
  eventsIn: (s) => (s.context.run >= 3 ? [] : [...EVENTS]),
});

test("every phase of the run is reachable", () => {
  expect(new Set(walk.states.map((s) => s.value))).toEqual(
    new Set(["waiting", "opening", "live", "exited", "failed", "lost"])
  );
});

test("a terminal is held exactly while it is live or its output is kept after the exit", () => {
  for (const state of walk.states)
    expect(state.context.terminalId !== null).toBe(
      state.value === "live" || state.value === "exited"
    );
});

test("a run goes live only with the terminal opened for that run", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (nextState.value !== "live" || state.value === "live") continue;

    expect(event.type === "opened" && event.run).toBe(state.context.run);
  }
});

test("a command runs again only on a click or the first time the Host is there", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (nextState.context.run === state.context.run) continue;

    expect(
      event.type === "runAgain" || (event.type === "home" && state.context.run === 0)
    ).toBeTrue();
  }
});

test("V-344: a run may take focus only when the user's click started it", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (!nextState.context.clicked || state.context.clicked) continue;

    expect(event.type === "runAgain" || (event.type === "home" && event.clicked)).toBeTrue();
  }

  for (const state of walk.states)
    if (state.value === "waiting") expect(state.context.clicked).toBeFalse();
});

test("the exit is reported once, when the live run's own terminal exits", () => {
  for (const { state, event, actions } of walk.edges) {
    const reported = actions.some((a) => a.type === "exited");

    expect(reported).toBe(
      state.value === "live" &&
        event.type === "status" &&
        event.terminalId === state.context.terminalId &&
        event.status.kind === "exited"
    );
  }
});

test("a live run whose own terminal fails moves to failed and lets the terminal go", () => {
  const failing = walk.edges.filter(
    ({ state, event }) =>
      state.value === "live" &&
      event.type === "status" &&
      event.terminalId === state.context.terminalId &&
      event.status.kind === "failed"
  );

  expect(failing.length).toBeGreaterThan(0);

  for (const { nextState } of failing) {
    expect(nextState.value).toBe("failed");
    expect(nextState.context.terminalId).toBeNull();
    expect(nextState.context.ended).toContain("Lost");
  }
});

test("each phase renders its terminal, its waiting line, or its ended line with Run again, never two", () => {
  for (const { snapshot, rendered } of renderEach(walk, (s) =>
    render(
      <TooltipProvider>
        <HarnessTerminalView
          run={s}
          argv={["claude", "login"]}
          surface={(id) => <i data-testid="surface" data-id={id} />}
          onRunAgain={() => undefined}
          onClose={() => undefined}
        />
      </TooltipProvider>
    )
  )) {
    const surface = rendered.container.querySelector("[data-testid=surface]");
    const text = rendered.container.textContent ?? "";
    const runAgain = within(rendered.container).queryByRole("button", { name: "Run again" });

    expect(surface?.getAttribute("data-id") ?? null).toBe(snapshot.context.terminalId);
    expect(text.includes(WAITING_FOR_HOST)).toBe(snapshot.value === "waiting");
    expect(text.includes(HOST_LOST)).toBe(snapshot.value === "lost");
    expect(runAgain !== null).toBe(["exited", "failed", "lost"].includes(snapshot.value));
    rendered.unmount();
  }
});
