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
  confirmed: [true, false],
};

type Input = {
  readonly online: boolean;
  readonly userAccess: boolean;
  readonly view: keyof typeof VIEWS;
  readonly accounts: keyof typeof ACCOUNTS;
  readonly turningOn: boolean;
  readonly readFailure: string | null;
  readonly failure: string | null;
  readonly confirmed: boolean;
};

const phaseFor = (input: Input) =>
  phaseOf({
    ...BASE,
    ...input,
    view: VIEWS[input.view],
    accounts: ACCOUNTS[input.accounts],
  });

/** A read failed before this visit confirmed the older view it would otherwise show. */
const stale = (input: Input) =>
  input.view !== "none" && !input.confirmed && input.readFailure !== null;

/** Online, with access, over a route that is known and off: what the user can act on. */
const actionable = (input: Input) =>
  input.online && input.userAccess && input.view === "off" && !stale(input);

test("Checking… shows only while a first read is on its way, never after it failed or without access", () => {
  forEveryCombination(domains, (input) => {
    const { kind } = phaseFor(input);
    const waiting = input.online && input.userAccess && input.view === "none";

    expect(kind === "checking").toBe(waiting && input.readFailure === null);
    expect(kind === "failed").toBe(
      (waiting && input.readFailure !== null) || (input.online && stale(input))
    );
  });
});

test("without user access, a route that isn't on says so, whatever else is known", () => {
  forEveryCombination(domains, (input) => {
    const { kind } = phaseFor(input);
    const on = input.view === "on" || input.view === "connecting";

    expect(kind === "no-access").toBe(input.online && !input.userAccess && !on && !stale(input));
  });
});

test("Turning on… shows exactly while a switch is out over a route that is off", () => {
  forEveryCombination(domains, (input) => {
    expect(phaseFor(input).kind === "turning-on").toBe(actionable(input) && input.turningOn);
  });
});

test("Couldn't turn on shows exactly when it failed, with the access and account it needs, over a route that is off", () => {
  forEveryCombination(domains, (input) => {
    const expected =
      actionable(input) &&
      !input.turningOn &&
      input.accounts === "signed in" &&
      input.failure !== null;

    expect(phaseFor(input).kind === "error").toBe(expected);
  });
});

test("Couldn't check shows over an older view only until this visit's read answers", () => {
  forEveryCombination(domains, (input) => {
    if (!input.online || input.view === "none") return;

    expect(phaseFor(input).kind === "failed").toBe(stale(input));
  });
});
