import { beforeEach, describe, expect, test } from "bun:test";
import type { WebAppAccessView } from "../../../../shared/webAppAccessContract.ts";
import { walkMachine } from "@polaris/view-state/testing";
import { transition } from "xstate";
import {
  switchReady,
  type WebAppEvent,
  type WebAppSnapshot,
  wantsRead,
  webAppAccessMachine,
  webAppAccessRoutes,
} from "./machine.ts";

const OFF: WebAppAccessView = { state: "off", connected: false, account: null, accountId: null };

const APPROVAL = {
  url: "https://auth.polaris.lux.dev/account#bindHost=ab",
  expiresAt: "",
  login: "rvale",
};

const ON: WebAppAccessView = {
  state: "on",
  connected: true,
  account: {
    issuer: "https://auth.polaris.lux.dev",
    personId: "p1",
    login: "rvale",
    serverLabel: "Polaris Cloud",
  },
  accountId: "a1",
};

const H = "studio";

const context = () => webAppAccessRoutes.get(H).context;

const readAs = (view: WebAppAccessView) => {
  webAppAccessRoutes.send(H, { type: "read" });
  webAppAccessRoutes.send(H, { type: "answered", attempt: context().attempt, view });
};

beforeEach(() => webAppAccessRoutes.clear());

describe("the Web App access route", () => {
  test("turning on waits for a chosen Account", () => {
    readAs(OFF);

    expect(webAppAccessRoutes.send(H, { type: "turnOn" })).toBe(false);
    webAppAccessRoutes.send(H, { type: "choose", accountId: "a1" });
    expect(webAppAccessRoutes.send(H, { type: "turnOn" })).toBe(true);
    expect(webAppAccessRoutes.get(H).value).toBe("turningOn");
  });

  test("turning on waits for this visit's read: an earlier visit's route never decides it", () => {
    readAs(OFF);
    webAppAccessRoutes.send(H, { type: "choose", accountId: "a1" });
    webAppAccessRoutes.send(H, { type: "leave" });

    expect(webAppAccessRoutes.send(H, { type: "turnOn" })).toBe(false);
  });

  test("a passkey refusal marks the chosen Account until the route is seen on with it", () => {
    readAs(OFF);
    webAppAccessRoutes.send(H, { type: "choose", accountId: "a1" });
    webAppAccessRoutes.send(H, { type: "turnOn" });
    webAppAccessRoutes.send(H, {
      type: "turnOnFailed",
      attempt: context().attempt,
      failure: { message: "Add a passkey", passkey: true },
    });

    expect(context().needsPasskey).toEqual(["a1"]);
    expect(context().failure?.passkey).toBe(true);

    webAppAccessRoutes.send(H, { type: "turnOn" });
    webAppAccessRoutes.send(H, { type: "changed", attempt: context().attempt, view: ON });

    expect(context().needsPasskey).toEqual([]);
    expect(context().failure).toBeNull();
  });

  test("a connecting poll answered after a switch started is dropped", () => {
    readAs({ ...ON, connected: false });
    webAppAccessRoutes.send(H, { type: "poll" });
    const stale = context().attempt;
    webAppAccessRoutes.send(H, { type: "turnOff", binding: ON.account });
    webAppAccessRoutes.send(H, { type: "answered", attempt: stale, view: ON });

    expect(webAppAccessRoutes.get(H).value).toBe("turningOff");
    webAppAccessRoutes.send(H, { type: "changed", attempt: context().attempt, view: OFF });
    expect(context().view?.state).toBe("off");
  });

  test("a newer read supersedes a pending read, and its failure revokes confirmation", () => {
    readAs(ON);
    webAppAccessRoutes.send(H, { type: "read" });
    const stale = context().attempt;
    webAppAccessRoutes.send(H, { type: "read" });
    webAppAccessRoutes.send(H, { type: "answered", attempt: stale, view: OFF });
    webAppAccessRoutes.send(H, { type: "readFailed", attempt: context().attempt, message: "away" });
    expect(context().readFailure).toBe("away");
    expect(switchReady(webAppAccessRoutes.get(H))).toBe(false);
  });

  test("a turn-on that asks for approval waits on the same attempt, and lands when it's given", () => {
    readAs(OFF);
    webAppAccessRoutes.send(H, { type: "choose", accountId: "a1" });
    webAppAccessRoutes.send(H, { type: "turnOn" });
    const attempt = context().attempt;

    webAppAccessRoutes.send(H, { type: "approve", attempt, approval: APPROVAL });
    expect(webAppAccessRoutes.get(H).value).toBe("approving");
    expect(context().approval).toEqual(APPROVAL);

    webAppAccessRoutes.send(H, { type: "changed", attempt, view: ON });
    expect(webAppAccessRoutes.get(H).value).toBe("idle");
    expect(context().approval).toBeNull();
    expect(context().view).toEqual(ON);
  });

  test("a cancelled approval drops the late answer and leaves the route off with no failure", () => {
    readAs(OFF);
    webAppAccessRoutes.send(H, { type: "choose", accountId: "a1" });
    webAppAccessRoutes.send(H, { type: "turnOn" });
    const attempt = context().attempt;
    webAppAccessRoutes.send(H, { type: "approve", attempt, approval: APPROVAL });

    expect(webAppAccessRoutes.send(H, { type: "cancel" })).toBe(true);
    webAppAccessRoutes.send(H, { type: "changed", attempt, view: ON });
    webAppAccessRoutes.send(H, {
      type: "turnOnFailed",
      attempt,
      failure: { message: "Cancelled.", passkey: false },
    });

    expect(context().view).toEqual(OFF);
    expect(context().failure).toBeNull();
    expect(context().approval).toBeNull();
    expect(switchReady(webAppAccessRoutes.get(H))).toBe(true);
  });

  test("an approval that lapses fails the turn-on with its reason", () => {
    readAs(OFF);
    webAppAccessRoutes.send(H, { type: "choose", accountId: "a1" });
    webAppAccessRoutes.send(H, { type: "turnOn" });
    const attempt = context().attempt;
    webAppAccessRoutes.send(H, { type: "approve", attempt, approval: APPROVAL });
    webAppAccessRoutes.send(H, {
      type: "turnOnFailed",
      attempt,
      failure: { message: "lapsed", passkey: false },
    });

    expect(webAppAccessRoutes.get(H).value).toBe("idle");
    expect(context().failure?.message).toBe("lapsed");
    expect(context().approval).toBeNull();
  });

  test("turning off needs the route on", () => {
    readAs(OFF);
    expect(webAppAccessRoutes.send(H, { type: "turnOff", binding: ON.account })).toBe(false);

    readAs(ON);
    expect(webAppAccessRoutes.send(H, { type: "turnOff", binding: ON.account })).toBe(true);
  });
});

const ATTEMPTS = [1, 2, 3, 4];

const EVENTS: ReadonlyArray<WebAppEvent> = [
  { type: "read" },
  { type: "poll" },
  { type: "choose", accountId: "a1" },
  { type: "turnOn" },
  { type: "turnOff", binding: ON.account },
  { type: "leave" },
  { type: "cancel" },
  ...ATTEMPTS.flatMap((attempt): ReadonlyArray<WebAppEvent> => [
    { type: "answered", attempt, view: OFF },
    { type: "answered", attempt, view: ON },
    { type: "readFailed", attempt, message: "timed out" },
    { type: "changed", attempt, view: OFF },
    { type: "changed", attempt, view: ON },
    { type: "changed", attempt, view: null },
    { type: "turnOnFailed", attempt, failure: { message: "no", passkey: false } },
    { type: "approve", attempt, approval: APPROVAL },
  ]),
];

// Past the last attempt nothing new starts, so the walk stays finite.
const walk = walkMachine(webAppAccessMachine, {
  events: EVENTS,
  eventsIn: (s) =>
    s.context.attempt >= ATTEMPTS.length
      ? EVENTS.filter(
          (e) => "attempt" in e || e.type === "leave" || e.type === "choose" || e.type === "cancel"
        )
      : EVENTS,
});

const step = (s: WebAppSnapshot, event: WebAppEvent) =>
  transition(webAppAccessMachine, s, event)[0];

/** What the page does once mounted on a Host that answers `view`: settle what's in flight, read if asked. */
const settleShown = (s: WebAppSnapshot, view: WebAppAccessView) => {
  const { attempt } = s.context;
  let next = s;

  if (s.value === "reading") next = step(next, { type: "answered", attempt, view });

  if (s.value === "turningOn" || s.value === "turningOff" || s.value === "approving")
    next = step(next, { type: "changed", attempt, view });

  if (wantsRead(next)) {
    next = step(next, { type: "read" });
    next = step(next, { type: "answered", attempt: next.context.attempt, view });
  }

  return next;
};

describe("the Web App access route, walked", () => {
  test("from every reachable state, once shown and settled, the switch works", () => {
    expect(walk.states.length).toBeGreaterThan(20);

    for (const s of walk.states) {
      if (s.context.readFailure !== null && s.value === "idle") continue;

      for (const view of [OFF, ON]) {
        const shown = settleShown(s, view);
        const toggle = shown.context.view?.state === "on" ? "turnOff" : "turnOn";
        const chosen = step(shown, { type: "choose", accountId: "a1" });

        expect(switchReady(chosen)).toBe(true);
        expect(
          step(
            chosen,
            toggle === "turnOff" ? { type: toggle, binding: ON.account } : { type: toggle }
          ).value
        ).toBe(toggle === "turnOff" ? "turningOff" : "turningOn");
      }
    }
  });

  test("a new visit, stale answer or failed poll never authorizes a switch", () => {
    for (const s of walk.states) {
      const next = step(step(s, { type: "leave" }), { type: "read" });
      expect(switchReady(next)).toBe(false);

      if (next.value !== "reading") continue;
      const { attempt } = next.context;
      const stale = step(next, { type: "answered", attempt: attempt - 1, view: ON });
      expect(switchReady(stale)).toBe(false);
      const on = step(stale, { type: "answered", attempt, view: ON });
      expect(switchReady(on)).toBe(true);
      const poll = step(on, { type: "poll" });

      const failed = step(poll, {
        type: "readFailed",
        attempt: poll.context.attempt,
        message: "away",
      });

      expect(switchReady(failed)).toBe(false);
      expect(wantsRead(failed)).toBe(false);
    }
  });

  test("an old switch handler cannot disable a different binding", () => {
    readAs(ON);

    const binding = {
      issuer: "https://auth.example",
      personId: "p2",
      login: "ops",
      serverLabel: "Work",
    };

    readAs({ ...ON, account: binding });
    expect(webAppAccessRoutes.send(H, { type: "turnOff", binding: ON.account })).toBe(false);
    expect(webAppAccessRoutes.send(H, { type: "turnOff", binding })).toBe(true);
  });

  test("the switch is ready only where its events are taken", () => {
    for (const s of walk.states) {
      if (!switchReady(s) || s.context.view === null) continue;
      const chosen = step(s, { type: "choose", accountId: "a1" });
      const toggle = s.context.view.state === "on" ? "turnOff" : "turnOn";

      expect(
        step(
          chosen,
          toggle === "turnOff" ? { type: toggle, binding: ON.account } : { type: toggle }
        ).value
      ).not.toBe(chosen.value);
    }
  });

  test("leaving and coming back mid-switch: it settles unconfirmed, then a read confirms it", () => {
    readAs(ON);
    webAppAccessRoutes.send(H, { type: "turnOff", binding: ON.account });
    const attempt = context().attempt;
    webAppAccessRoutes.send(H, { type: "leave" });
    webAppAccessRoutes.send(H, { type: "changed", attempt, view: OFF });

    const settled = webAppAccessRoutes.get(H);

    expect(switchReady(settled)).toBe(false);
    expect(wantsRead(settled)).toBe(true);
  });
});

test("walked, an approval is never shown outside the wait for it", () => {
  for (const s of walk.states) expect(s.context.approval !== null).toBe(s.value === "approving");
});
