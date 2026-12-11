import { SessionId } from "@polaris/protocol";
import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { Predicate } from "effect";
import { SIGHTLINE_SETTINGS } from "../../settings/fixtures.ts";
import { type LastAction, type SetupAgentEvent, setupAgentMachine } from "./agentActions.ts";
import { AskLine, SetUpLine, setupAgentViewOf } from "./agentView.ts";
import { FixedSlot, fixedSlotOf } from "./useSetupPlace.ts";

const S2 = SessionId.make("s2");

const OUTCOMES = [
  { kind: "sent", sessionId: S2 },
  { kind: "waiting" },
  { kind: "failed", message: "bridge gone" },
] as const;

const ENDS = [
  { kind: "started", sessionId: S2 },
  { kind: "failed", message: "no write", fix: null },
] as const;

const EVENTS: ReadonlyArray<SetupAgentEvent> = [
  { type: "ask" },
  { type: "setUp" },
  ...[1, 2].flatMap((attempt) => [
    ...OUTCOMES.map((outcome) => ({ type: "asked" as const, attempt, outcome })),
    { type: "installed" as const, attempt },
    ...ENDS.map((outcome) => ({ type: "setUpEnded" as const, attempt, outcome })),
  ]),
];

const walk = walkMachine(setupAgentMachine, {
  events: [...EVENTS],
  // A third attempt repeats the second's states.
  eventsIn: (s) =>
    s.context.attempt > 2 || (s.context.attempt === 2 && s.value === "idle") ? [] : EVENTS,
});

test("every phase is reachable", () => {
  expect(new Set(walk.states.map((s) => s.value))).toEqual(
    new Set(["idle", "asking", "installing", "starting"])
  );
});

test("an action starts only from idle, so two never run at once for one session", () => {
  for (const { state, event, nextState } of walk.edges)
    if ((event.type === "ask" || event.type === "setUp") && state.value !== "idle")
      expect(nextState).toEqual(state);
});

test("a reply for another attempt changes nothing", () => {
  for (const { state, event, nextState } of walk.edges)
    if ("attempt" in event && event.attempt !== state.context.attempt)
      expect(nextState).toEqual(state);
});

test("a new action clears the last one's outcome until it ends", () => {
  for (const s of walk.states) if (s.value !== "idle") expect(s.context.last).toBeNull();
});

const LASTS: ReadonlyArray<LastAction | null> = [
  null,
  ...OUTCOMES.map((outcome): LastAction => ({ by: "ask", outcome })),
  ...ENDS.map((outcome): LastAction => ({ by: "setUp", outcome })),
];

const VIEW = {
  phase: ["idle", "asking", "installing", "starting"],
  last: LASTS,
  route: ["steer", "send", "wait", "start"],
} as const;

test("the ask line shows exactly when an ask ended, and 'still starting' only while it starts", () => {
  forEveryCombination(VIEW, (input) => {
    const view = setupAgentViewOf(input);
    const ask = input.last?.by === "ask" ? input.last.outcome : null;
    const stale = ask?.kind === "waiting" && input.route !== "wait";

    expect(AskLine.$is("Outcome")(view.ask)).toBe(input.phase === "idle" && ask !== null && !stale);
    expect(view.busy).toBe(input.phase !== "idle");
  });
});

test("Set up tracing's line follows its own phase, and never shows beside an ask's", () => {
  forEveryCombination(VIEW, (input) => {
    const view = setupAgentViewOf(input);

    expect(SetUpLine.$is("Installing")(view.setUp)).toBe(input.phase === "installing");
    expect(SetUpLine.$is("Starting")(view.setUp)).toBe(input.phase === "starting");
    expect(SetUpLine.$is("Ended")(view.setUp)).toBe(
      input.phase === "idle" && input.last?.by === "setUp"
    );
    expect(AskLine.$is("Outcome")(view.ask) && !SetUpLine.$is("None")(view.setUp)).toBe(false);
  });
});

const FOUND = SIGHTLINE_SETTINGS.detectedExporters;

test("the fixed-exporter slot is empty exactly while detection reads, and a card only with exporters", () => {
  forEveryCombination(
    {
      available: [true, false],
      settings: ["loading", "ready", "failed"],
      putOff: [false, true],
      exporters: [[], FOUND],
    },
    (input) => {
      const slot = fixedSlotOf(input);
      const live = input.available && !input.putOff;

      expect(Predicate.isTagged(slot, "Detecting")).toBe(live && input.settings === "loading");
      expect(FixedSlot.$is("Card")(slot)).toBe(
        live && input.settings === "ready" && input.exporters.length > 0
      );
    }
  );
});
