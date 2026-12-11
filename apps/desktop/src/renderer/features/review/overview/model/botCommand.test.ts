import { walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { botCommandMachine, botMenuViewOf } from "./botCommand.ts";
import { BOT_COMMANDS } from "./botSummary.ts";

const [review, , memory] = BOT_COMMANDS;

if (review === undefined || memory === undefined) throw new Error("BOT_COMMANDS changed");

const EVENTS = [
  { type: "choose", command: review, confirmed: false },
  { type: "choose", command: review, confirmed: true },
  { type: "choose", command: memory, confirmed: true },
  { type: "menuClosed" },
  { type: "type", text: "" },
  { type: "type", text: "Ask a DBA" },
  { type: "post" },
  { type: "cancel" },
  { type: "succeed" },
  { type: "fail", message: "refused" },
] as const;

const walk = walkMachine(botCommandMachine, { events: [...EVENTS] });

/** What a step emitted, as the store's `step` hands it on. */
const emitted = (
  actions: ReadonlyArray<{ readonly kind?: string; readonly event?: { readonly type: string } }>
) => actions.flatMap((a) => (a.kind === "emit" && a.event !== undefined ? [a.event] : []));

const posts = (actions: Parameters<typeof emitted>[0]) =>
  emitted(actions).filter((e) => e.type === "post").length;

test("every phase of a bot command is reachable", () => {
  expect(new Set(walk.states.map((s) => s.value))).toEqual(
    new Set(["idle", "queued", "confirming", "posting"])
  );
});

test("a step posts exactly when it leaves a state that wasn't posting for posting", () => {
  for (const { state, nextState, actions } of walk.edges)
    expect(posts(actions)).toBe(state.value !== "posting" && nextState.value === "posting" ? 1 : 0);
});

test("Teach never posts without words", () => {
  for (const { nextState, actions } of walk.edges)
    if (posts(actions) > 0 && nextState.context.command?.command === "memory")
      expect(nextState.context.text.trim()).not.toBe("");
});

test("a failed post's error shows in its confirm, and choosing, posting or cancelling clears it", () => {
  for (const { state, event, nextState } of walk.edges) {
    const error = botMenuViewOf(nextState).error;

    if (event.type === "fail" && state.value === "posting" && state.context.confirm !== "dismissed")
      expect(error).toBe("refused");

    const left = state.value !== nextState.value;

    if (["choose", "cancel"].includes(event.type) || (event.type === "post" && left))
      expect(error).toBeNull();
  }
});

test("a dismissed confirm never reopens on its own, and its failure is said elsewhere", () => {
  for (const { state, event, nextState, actions } of walk.edges) {
    if (state.value !== "posting" || state.context.confirm !== "dismissed") continue;

    expect(botMenuViewOf(nextState).confirm).toBeNull();

    if (event.type === "fail") expect(emitted(actions).map((e) => e.type)).toContain("failed");
  }
});

test("Cancel leaves no words and no error for the next command", () => {
  for (const { state, event, nextState } of walk.edges)
    if (event.type === "cancel" && state.value !== "posting")
      expect(nextState.context).toEqual({ command: null, text: "", error: null, confirm: "none" });
});
