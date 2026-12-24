import { walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { EventFromLogic } from "xstate";
import { openReveals, revealInDiff, revealInReview, revealMachine, reveals } from "./reveal.ts";

type RevealEvent = EventFromLogic<typeof revealMachine>;

const at = (nonce: number) => ({ path: "src/serve.ts", side: "new" as const, line: 4, nonce });

// Two requests and a reply to each, so a reply to the replaced one is offered in every state.
const EVENTS: ReadonlyArray<RevealEvent> = [
  { type: "reveal", request: at(1) },
  { type: "reveal", request: at(2) },
  { type: "opened", nonce: 1 },
  { type: "opened", nonce: 2 },
  { type: "scrolled", nonce: 1 },
  { type: "scrolled", nonce: 2 },
  { type: "picked", path: "src/serve.ts" },
  { type: "picked", path: "src/other.ts" },
];

const walk = walkMachine(revealMachine, { events: EVENTS });

test("every reachable state is visited: idle, and asked and opened for each request", () => {
  const seen = walk.states.map((s) => `${String(s.value)}:${s.context.request?.nonce ?? "-"}`);

  expect(seen.toSorted()).toEqual(["asked:1", "asked:2", "idle:-", "opened:1", "opened:2"]);
});

test("a request ends once its diff scrolled, so nothing is left to replay on the next mount", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "scrolled" || state.context.request?.nonce !== event.nonce) continue;

    expect([nextState.value, nextState.context.request]).toEqual(["idle", null]);
  }

  for (const s of walk.states) if (s.matches("idle")) expect(s.context.request).toBeNull();
});

test("a reply for a request that was replaced or already done changes nothing", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type === "reveal" || event.type === "picked") continue;

    if (state.context.request?.nonce === event.nonce) continue;

    expect(nextState).toBe(state);
  }
});

test("a new request always waits to be opened, whatever the last one reached", () => {
  for (const { event, nextState } of walk.edges) {
    if (event.type !== "reveal") continue;

    expect([nextState.value, nextState.context.request]).toEqual(["asked", event.request]);
  }
});

test("picking another file drops a pending reveal; picking its own file keeps it", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "picked" || state.context.request === null) continue;

    if (event.path === state.context.request.path) expect(nextState).toBe(state);
    else expect([nextState.value, nextState.context.request]).toEqual(["idle", null]);
  }
});

test("closing a Review drops its pending reveal, so reopening it never scrolls", () => {
  const close = openReveals("pull:acme/atlas#7");

  revealInDiff("src/serve.ts", 4);
  expect(reveals.get("pull:acme/atlas#7").matches("asked")).toBe(true);
  close();

  expect(reveals.get("pull:acme/atlas#7").matches("idle")).toBe(true);
  // No Review is open: a reveal asks nothing.
  revealInDiff("src/serve.ts", 4);
  expect(reveals.get("pull:acme/atlas#7").matches("idle")).toBe(true);
});

const asked = (key: string) => reveals.get(key).context.request?.path ?? null;

test("a place asked of a Review that isn't open yet is revealed once, when it opens", async () => {
  revealInReview("pull:acme/atlas#7", "src/serve.ts", 4);

  // React's Strict Mode opens, closes and opens again before the Review is used.
  openReveals("pull:acme/atlas#7")();
  const close = openReveals("pull:acme/atlas#7");

  expect(asked("pull:acme/atlas#7")).toBe("src/serve.ts");
  close();
  await Promise.resolve();

  const again = openReveals("pull:acme/atlas#7");

  expect(asked("pull:acme/atlas#7")).toBeNull();
  again();
});

test("another Review opening first drops the place, and never shows it", async () => {
  revealInReview("pull:acme/atlas#7", "src/serve.ts", 4);
  openReveals("pull:acme/atlas#8")();
  expect(asked("pull:acme/atlas#8")).toBeNull();
  await Promise.resolve();

  const close = openReveals("pull:acme/atlas#7");

  expect(asked("pull:acme/atlas#7")).toBeNull();
  close();
});

test("a place asked of the open Review is revealed at once, and of another waits for that one", () => {
  const close = openReveals("pull:acme/atlas#7");

  revealInReview("pull:acme/atlas#7", "src/a.ts", 1);
  revealInReview("pull:acme/atlas#8", "src/b.ts", 1);
  expect(asked("pull:acme/atlas#7")).toBe("src/a.ts");
  close();

  const next = openReveals("pull:acme/atlas#8");

  expect(asked("pull:acme/atlas#8")).toBe("src/b.ts");
  next();
});
