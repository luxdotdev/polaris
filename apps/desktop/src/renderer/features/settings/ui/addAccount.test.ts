import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { AccountLine, accountLineOf, addAccountMachine, flowOf } from "./addAccount.ts";

const observe = (flow: string | null, failed: boolean, signedIn: number) =>
  ({ type: "observe", flow, failed, signedIn }) as const;

const EVENTS = [
  { type: "add" },
  observe(null, false, 0),
  observe(null, true, 0),
  observe(null, false, 1),
  observe("browser", false, 0),
  observe("device 1", false, 0),
  observe("device 2", false, 0),
  { type: "start", from: "device 1" },
  { type: "cancel" },
  { type: "cancelRefused" },
] as const;

const walk = walkMachine(addAccountMachine, { events: [...EVENTS] });

const open = (value: string) => value !== "closed";

test("every phase of Add account is reachable", () => {
  expect(new Set(walk.states.map((s) => s.value))).toEqual(
    new Set(["closed", "choosing", "signingIn", "restarting", "cancelling"])
  );
});

test("the card closes only on Cancel, a sign-in that ended without failing, or an Account newly signed in", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (!open(state.value) || open(nextState.value)) continue;

    const ended =
      event.type === "observe" &&
      event.flow === null &&
      ((state.value === "signingIn" && !event.failed) ||
        state.value === "cancelling" ||
        event.signedIn > state.context.signedIn);

    expect(event.type === "cancel" || ended).toBeTrue();
  }
});

test("a sign-in that ends without failing, or a cancelled one ending, always closes the card", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "observe" || event.flow !== null) continue;

    if ((state.value === "signingIn" && !event.failed) || state.value === "cancelling")
      expect(nextState.value).toBe("closed");
  }
});

test("a restart's gap, the old flow gone before the new one, never closes the card", () => {
  for (const { state, event, nextState } of walk.edges)
    if (
      state.value === "restarting" &&
      event.type === "observe" &&
      event.flow === null &&
      !event.failed &&
      event.signedIn <= state.context.signedIn
    )
      expect(nextState.value).toBe("restarting");
});

test("a sign-in the feed shows always has the card open, unless it is being cancelled", () => {
  for (const { event, nextState } of walk.edges)
    if (event.type === "observe" && event.flow !== null)
      expect(["signingIn", "restarting", "cancelling"]).toContain(nextState.value);
});

test("a refused cancel puts the running sign-in back", () => {
  for (const { state, event, nextState } of walk.edges)
    if (event.type === "cancelRefused" && state.value === "cancelling")
      expect(nextState.value).toBe("signingIn");
});

test("a flow is named by its kind and expiry, never its code, link or server", () => {
  const named = flowOf({
    kind: "device",
    server: "https://auth.example.com",
    userCode: "WDJB-MJHT",
    verificationUri: "https://auth.example.com/device?user_code=WDJB-MJHT",
    expiresAt: 42,
    failure: null,
  });

  expect(named).toBe("device 42");
});

test("each status line shows exactly when its condition holds, one at a time", () => {
  forEveryCombination(
    {
      own: [false, true],
      signIn: [null, "browser", "device"],
      failure: [null, "The server said no"],
    },
    (input) => {
      const line = accountLineOf(input);

      expect(AccountLine.$is("Waiting")(line)).toBe(input.signIn === "browser");
      expect(AccountLine.$is("Failed")(line)).toBe(input.signIn === null && input.failure !== null);
      expect(AccountLine.$is("OwnServer")(line)).toBe(
        input.own && input.signIn === null && input.failure === null
      );
    }
  );
});
