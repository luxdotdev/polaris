import { beforeEach, describe, expect, test } from "bun:test";
import type { WebAppAccessView } from "../../../../shared/webAppAccessContract.ts";
import { webAppAccessRoutes } from "./machine.ts";

const OFF: WebAppAccessView = { state: "off", connected: false, account: null, accountId: null };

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

  test("a read answered after a switch started is dropped", () => {
    readAs(OFF);
    webAppAccessRoutes.send(H, { type: "choose", accountId: "a1" });
    webAppAccessRoutes.send(H, { type: "read" });
    const stale = context().attempt;
    webAppAccessRoutes.send(H, { type: "turnOn" });
    webAppAccessRoutes.send(H, { type: "answered", attempt: stale, view: OFF });

    expect(webAppAccessRoutes.get(H).value).toBe("turningOn");
    webAppAccessRoutes.send(H, { type: "changed", attempt: context().attempt, view: ON });
    expect(context().view?.state).toBe("on");
  });

  test("turning off needs the route on", () => {
    readAs(OFF);
    expect(webAppAccessRoutes.send(H, { type: "turnOff" })).toBe(false);

    readAs(ON);
    expect(webAppAccessRoutes.send(H, { type: "turnOff" })).toBe(true);
  });
});
