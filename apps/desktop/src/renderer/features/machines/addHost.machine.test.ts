import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { type AddEvent, addHostMachine, canAdd, type Picked } from "./addHost.ts";

const STUDIO: Picked = { kind: "ssh", alias: "studio" };

const UBUNTU: Picked = { kind: "wsl", alias: "Ubuntu" };

const EVENTS: ReadonlyArray<AddEvent> = [
  { type: "open" },
  { type: "pick", picked: STUDIO },
  { type: "pick", picked: UBUNTU },
  { type: "add" },
  ...[0, 1, 2, 3].flatMap((attempt): ReadonlyArray<AddEvent> => [
    { type: "added", attempt, key: "ssh:studio", label: "studio" },
    { type: "refused", attempt },
  ]),
  { type: "close" },
];

const walk = walkMachine(addHostMachine, {
  events: EVENTS,
  // Attempts past 3 add nothing new: offer no add or close beyond them.
  eventsIn: (s) =>
    s.context.attempt >= 3 ? EVENTS.filter((e) => e.type !== "add" && e.type !== "close") : EVENTS,
});

test("a reply lands only on the add it answers: never after Cancel, leaving, or a newer add", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (nextState.value !== "added" || state.value === "added") continue;

    expect(state.value).toBe("adding");
    expect(event).toMatchObject({ type: "added", attempt: state.context.attempt });
  }

  expect(walk.edges.some((e) => e.state.value === "adding" && e.nextState.value === "added")).toBe(
    true
  );
});

test("the pick and the request it sends can't change while adding or added", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "pick" || state.value === "choosing") continue;

    expect(nextState.context.picked).toEqual(state.context.picked);
  }
});

test("closing from any state is closed, and every add after it needs a new open and pick", () => {
  for (const { event, nextState } of walk.edges) {
    if (event.type !== "close") continue;

    expect(nextState.value).toBe("closed");
    expect(nextState.context.picked).toBeNull();
    expect(nextState.context.added).toBeNull();
  }
});

const SSH_OFFERED: ReadonlyArray<ReadonlyArray<string>> = [[], ["studio"]];

const WSL_OFFERED: ReadonlyArray<ReadonlyArray<string>> = [[], ["Ubuntu"]];

test("Add host is live exactly when choosing a pick the form still offers", () => {
  forEveryCombination(
    {
      step: ["closed", "choosing", "adding", "added"] as const,
      picked: [null, STUDIO, UBUNTU],
      ssh: SSH_OFFERED,
      wsl: WSL_OFFERED,
    },
    ({ step, picked, ssh, wsl }) => {
      const offered = picked !== null && (picked.kind === "ssh" ? ssh : wsl).includes(picked.alias);

      expect(canAdd(step, picked, { ssh, wsl })).toBe(step === "choosing" && offered);
    }
  );
});
