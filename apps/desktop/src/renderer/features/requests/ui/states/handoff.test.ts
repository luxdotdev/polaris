/** Requests' ask hand-off (08-3) over every input; tracing setup is Traces' (agentView.test.ts). */
import { ACTION_STATES } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { AskLine, askViewOf } from "./handoff.ts";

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

test("a settled ask says who has the request: this session, a new one, or neither yet", () => {
  forEveryCombination(ASK_DOMAINS, ({ state, asked, hasSession }) => {
    const { line } = askViewOf({ state, asked }, hasSession);
    const done = state === "done";

    expect(AskLine.$is("HandedOff")(line) && line.started).toBe(done && asked === "started");
    expect(AskLine.$is("HandedOff")(line) && !line.started).toBe(
      done && (asked === "steered" || asked === "sent")
    );
    expect(AskLine.$is("Waiting")(line)).toBe(done && asked === "waiting");
    expect(AskLine.$is("None")(line)).toBe(state === "idle");
  });
});
