import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { phaseOf } from "./model.ts";
import { ACCOUNT, accountsOf, BASE, OFF, ON } from "./preview/fixtures.ts";

const ACCOUNTS = {
  "signed in": accountsOf([ACCOUNT]),
  "signing in": accountsOf([], true),
  "signed out": accountsOf([]),
};

const VIEWS = { none: null, off: OFF, connecting: { ...ON, connected: false }, on: ON };

const domains = {
  online: [true, false],
  userAccess: [true, false],
  view: ["none", "off", "connecting", "on"] as const,
  accounts: ["signed in", "signing in", "signed out"] as const,
  turningOn: [false, true],
  readFailure: [null, "host not connected"],
  failure: [null, "HostNameTaken"],
};

const phaseFor = (input: {
  readonly online: boolean;
  readonly userAccess: boolean;
  readonly view: keyof typeof VIEWS;
  readonly accounts: keyof typeof ACCOUNTS;
  readonly turningOn: boolean;
  readonly readFailure: string | null;
  readonly failure: string | null;
}) =>
  phaseOf({
    ...BASE,
    ...input,
    view: VIEWS[input.view],
    accounts: ACCOUNTS[input.accounts],
  });

test("Checking… shows only while a first read is on its way, never after it failed or without access", () => {
  forEveryCombination(domains, (input) => {
    const { kind } = phaseFor(input);
    const waiting = input.online && input.userAccess && input.view === "none";

    expect(kind === "checking").toBe(waiting && input.readFailure === null);
    expect(kind === "failed").toBe(waiting && input.readFailure !== null);
  });
});

test("without user access, a route that isn't on says so, whatever else is known", () => {
  forEveryCombination(domains, (input) => {
    const { kind } = phaseFor(input);
    const on = input.view === "on" || input.view === "connecting";

    expect(kind === "no-access").toBe(input.online && !input.userAccess && !on);
  });
});

test("Couldn't turn on never outlives the access or the account it needs, nor a route that is on", () => {
  forEveryCombination(domains, (input) => {
    if (phaseFor(input).kind !== "error") return;

    expect(input.userAccess).toBe(true);
    expect(input.accounts).toBe("signed in");
    expect(input.view).toBe("off");
  });
});
