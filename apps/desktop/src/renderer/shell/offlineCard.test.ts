import { describe, expect, test } from "bun:test";
import { walkMachine } from "@polaris/view-state/testing";
import {
  CARD_EVENTS,
  type CardState,
  cardOpen,
  cardTakesFocus,
  createCardDriver,
  HOVER_OPEN_MS,
  offlineCardMachine,
} from "./offlineCard.ts";
import { virtualClock } from "./cardClock.testing.ts";

const walk = walkMachine(offlineCardMachine, { events: CARD_EVENTS });

const effectsOf = (actions: ReadonlyArray<unknown>): ReadonlyArray<string> =>
  actions.flatMap((a) => {
    // SAFETY: a step's actions are XState's executable action objects.
    const action = a as { readonly kind?: string; readonly event?: { readonly type: string } };

    return action.kind === "emit" && action.event !== undefined ? [action.event.type] : [];
  });

const timing = (state: CardState) => state === "opening" || state === "closing";

describe("the offline card (16-1)", () => {
  test("the walk reaches all six states", () => {
    expect(new Set(walk.states.map((s) => s.value))).toEqual(
      new Set(["hidden", "closed", "opening", "hover", "closing", "pinned"])
    );
  });

  test("a timer is pending exactly in the two waiting states, after every step", () => {
    for (const { state, event, nextState, actions } of walk.edges) {
      let pending = timing(state.value) && event.type !== "elapsed";

      for (const effect of effectsOf(actions)) pending = effect === "wait";

      expect({ from: state.value, event: event.type, pending }).toEqual({
        from: state.value,
        event: event.type,
        pending: timing(nextState.value),
      });
    }
  });

  test("with nothing to say the card is closed, from every state, and shows again closed", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (event.type === "hidden") expect(nextState.value).toBe("hidden");

      if (state.value === "hidden")
        expect(nextState.value).toBe(event.type === "shown" ? "closed" : "hidden");
    }
  });

  test("a timer that runs out with none pending changes nothing", () => {
    for (const { state, event, nextState } of walk.edges)
      if (event.type === "elapsed" && !timing(state.value))
        expect(nextState.value).toBe(state.value);
  });

  test("a press on a closed card opens it for the keyboard; only then does it take focus", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (event.type === "press" && state.value !== "hidden" && !cardOpen(state.value))
        expect(cardTakesFocus(nextState.value)).toBe(true);

      if (cardTakesFocus(nextState.value) && state.value !== nextState.value)
        expect(event.type).toBe("press");
    }
  });
});

describe("the card's one timer (LA-H5)", () => {
  test("a hover that left and came back opens only a full wait after it came back", () => {
    const { clock, advance } = virtualClock();
    const card = createCardDriver(clock);

    card.send({ type: "shown" });
    card.send({ type: "enter" });
    advance(100);
    card.send({ type: "leave" });
    advance(200);
    card.send({ type: "enter" });

    advance(200 + HOVER_OPEN_MS - 1);
    expect(card.get()).toBe("opening");
    advance(200 + HOVER_OPEN_MS);
    expect(card.get()).toBe("hover");
  });

  test("hiding stops the pending open, so the card waits closed when it shows again", () => {
    const { clock, advance, pending } = virtualClock();
    const card = createCardDriver(clock);

    card.send({ type: "shown" });
    card.send({ type: "enter" });
    card.send({ type: "hidden" });
    expect(pending()).toBe(0);

    card.send({ type: "shown" });
    advance(HOVER_OPEN_MS);
    expect(card.get()).toBe("closed");
  });

  test("reset leaves the card hidden with no timer", () => {
    const { clock, pending } = virtualClock();
    const card = createCardDriver(clock);

    card.send({ type: "shown" });
    card.send({ type: "enter" });
    card.reset();

    expect([card.get(), pending()]).toEqual(["hidden", 0]);
  });
});
