/** Requests' agent hand-offs (08-3): each card's view over every input, and every setup step. */
import { SessionId } from "@polaris/protocol";
import { ACTION_STATES } from "@polaris/view-state";
import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { AskLine, askViewOf, canSetUpTracing, tracingMachine } from "./handoff.ts";

const ASK_DOMAINS = {
  state: ACTION_STATES,
  asked: [null, "steered", "sent", "started", "waiting", "refused"] as const,
  hasSession: [false, true],
};

const handedOff = (asked: string | null) =>
  asked === "steered" || asked === "sent" || asked === "started";

test("asking is offered exactly when a session is shown, none is out and none has the request", () => {
  forEveryCombination(ASK_DOMAINS, ({ state, asked, hasSession }) => {
    const settledHere = state === "done" && handedOff(asked);

    expect(askViewOf({ state, asked }, hasSession).canAsk).toBe(
      hasSession && state !== "pending" && !settledHere
    );
  });
});

test("a refusal shows exactly when the last ask settled without a session taking it", () => {
  forEveryCombination(ASK_DOMAINS, ({ state, asked, hasSession }) => {
    const { line } = askViewOf({ state, asked }, hasSession);

    const refused =
      state === "failed" || (state === "done" && (asked === "refused" || asked === null));

    expect(AskLine.$is("Refused")(line)).toBe(refused);
  });
});

test("an ask out shows only as asking, whatever the last one answered", () => {
  forEveryCombination(ASK_DOMAINS, ({ state, asked, hasSession }) => {
    expect(AskLine.$is("Asking")(askViewOf({ state, asked }, hasSession).line)).toBe(
      state === "pending"
    );
  });
});

const SETUP_STATES = ["idle", "installing", "starting", "started", "failed"] as const;

test("adding tracing is offered exactly before a setup and after one that failed", () => {
  forEveryCombination({ state: SETUP_STATES, hasPlace: [false, true] }, ({ state, hasPlace }) => {
    expect(canSetUpTracing(state, hasPlace)).toBe(
      hasPlace && (state === "idle" || state === "failed")
    );
  });
});

const SESSION = SessionId.make("s-tracing");

const EVENTS = [
  { type: "install" },
  { type: "installed" },
  { type: "started", sessionId: SESSION },
  { type: "fail", message: "No skill for this Harness" },
] as const;

test("a setup installs once, starts at most one session, and only a failed one runs again", () => {
  const walk = walkMachine(tracingMachine, { events: EVENTS });

  expect([...new Set(walk.states.map((s) => s.value))].toSorted()).toEqual([
    "failed",
    "idle",
    "installing",
    "started",
    "starting",
  ]);

  for (const { state, event, nextState } of walk.edges) {
    if (event.type === "install")
      expect(nextState !== state).toBe(state.value === "idle" || state.value === "failed");

    if (state.value === "started") expect(nextState).toBe(state);

    if (nextState.value === "started" && nextState !== state) expect(state.value).toBe("starting");

    expect(nextState.context.sessionId !== null).toBe(nextState.value === "started");

    expect(nextState.context.message !== null).toBe(nextState.value === "failed");
  }
});
