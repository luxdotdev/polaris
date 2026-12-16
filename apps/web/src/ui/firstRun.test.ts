import { describe, expect, test } from "bun:test";
import { forEveryCombination } from "../../../../packages/view-state/src/testing.ts";
import { createHostSource } from "../bridge/index.ts";
import { createFakeCredentials } from "../fakeCredentials.ts";
import type { WebSession } from "./auth.ts";
import { FirstRun, FirstRunEvent, firstRunAt, initialFirstRun, stepFirstRun } from "./firstRun.ts";

const account = { handle: "rvale", hostCount: 3 };

const session: WebSession = {
  account,
  credentials: createFakeCredentials(),
  hosts: createHostSource(),
};

const STATES = [
  FirstRun.Opening(),
  FirstRun.Unreachable({ reason: "unreachable" }),
  FirstRun.SignIn({ leaving: null, again: "first" }),
  FirstRun.SignIn({ leaving: "github", again: "first" }),
  FirstRun.Passkey({ account, leaving: false }),
  FirstRun.Passkey({ account, leaving: true }),
  FirstRun.AddPasskey({ account }),
  FirstRun.BrowserLimit({ account }),
  FirstRun.Open({ session }),
];

const EVENTS = [
  FirstRunEvent.Opened({ result: session }),
  FirstRunEvent.Opened({ result: { needs: "passkey", account } }),
  FirstRunEvent.OpenFailed({ reason: "unsupported" }),
  FirstRunEvent.Retry(),
  FirstRunEvent.SignIn({ method: "passkey" }),
  FirstRunEvent.StepUp(),
  FirstRunEvent.Expired({ reason: "passkey" }),
  FirstRunEvent.Expired({ reason: "signed-out" }),
  FirstRunEvent.SignedOut(),
];

describe("the Web App's first run", () => {
  test("the Account Server's answer counts only while opening; a late one changes nothing", () => {
    forEveryCombination({ state: STATES, event: EVENTS }, ({ state, event }) => {
      const next = stepFirstRun(state, event);
      const answer = FirstRunEvent.$is("Opened")(event) || FirstRunEvent.$is("OpenFailed")(event);

      if (answer && !FirstRun.$is("Opening")(state)) expect(next).toBe(state);
    });
  });

  test("a second press while leaving for the Account Server does nothing", () => {
    forEveryCombination({ state: STATES, event: EVENTS }, ({ state, event }) => {
      const leaving =
        (FirstRun.$is("SignIn")(state) && state.leaving !== null) ||
        (FirstRun.$is("Passkey")(state) && state.leaving);

      const press = FirstRunEvent.$is("SignIn")(event) || FirstRunEvent.$is("StepUp")(event);

      if (leaving && press) expect(stepFirstRun(state, event)).toBe(state);
    });
  });

  test("a passkey that lapsed keeps the Account and asks for the passkey; signing out never does", () => {
    forEveryCombination({ state: STATES }, ({ state }) => {
      const lapsed = stepFirstRun(state, FirstRunEvent.Expired({ reason: "passkey" }));

      const hasAccount =
        FirstRun.$is("Passkey")(state) ||
        FirstRun.$is("AddPasskey")(state) ||
        FirstRun.$is("BrowserLimit")(state) ||
        FirstRun.$is("Open")(state);

      expect(lapsed._tag).toBe(hasAccount ? "Passkey" : "SignIn");
      expect(stepFirstRun(state, FirstRunEvent.SignedOut())._tag).toBe("SignIn");
    });
  });

  test("a session that ends while open says so on the sign-in card", () => {
    const next = stepFirstRun(
      FirstRun.Open({ session }),
      FirstRunEvent.Expired({ reason: "signed-out" })
    );

    expect(next).toEqual(FirstRun.SignIn({ leaving: null, again: "ended" }));
  });

  test("each answer leads to its screen", () => {
    const open = (result: Parameters<typeof FirstRunEvent.Opened>[0]["result"]) =>
      stepFirstRun(initialFirstRun, FirstRunEvent.Opened({ result }))._tag;

    expect(open(session)).toBe("Open");
    expect(open({ needs: "sign-in" })).toBe("SignIn");
    expect(open({ needs: "passkey", account })).toBe("Passkey");
    expect(open({ needs: "add-passkey", account })).toBe("AddPasskey");
    expect(open({ needs: "browser-limit", account })).toBe("BrowserLimit");
  });

  test("a browser over the limit checks again after revoking one, not after a network retry", () => {
    const full = FirstRun.BrowserLimit({ account });

    expect(stepFirstRun(full, FirstRunEvent.Retry())).toEqual(FirstRun.Opening());
  });

  test("a refused sign-in comes back to the sign-in card, not to opening", () => {
    expect(firstRunAt("?signin=failed")).toEqual(
      FirstRun.SignIn({ leaving: null, again: "refused" })
    );
    expect(firstRunAt("")._tag).toBe("Opening");
  });
});
