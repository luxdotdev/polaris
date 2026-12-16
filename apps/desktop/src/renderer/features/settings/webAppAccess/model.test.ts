import { forEveryCombination } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import type { PolarisAccountView } from "../../../../shared/accountsContract.ts";
import type { WebAppAccessView } from "../../../../shared/webAppAccessContract.ts";
import {
  ANNOUNCED,
  bindable,
  noteOf,
  type Phase,
  phaseOf,
  stateLine,
  switchable,
  triggerText,
} from "./model.ts";

const account = (id: string, login: string, cloud = true): PolarisAccountView => ({
  id,
  server: cloud ? "https://auth.polaris.lux.dev" : "https://auth.northwind.dev",
  serverLabel: cloud ? "Polaris Cloud" : "auth.northwind.dev",
  isPolarisCloud: cloud,
  login,
  name: "Rowan Vale",
  avatar: null,
  commitEmail: `${login}@example.com`,
  commitEmails: [],
  signedInAt: 0,
  signedOutAt: null,
});

const RVALE = account("a1", "rvale");

const WORK = account("a2", "rvale-work", false);

const OFF: WebAppAccessView = { state: "off", connected: false, account: null, accountId: null };

const ON: WebAppAccessView = {
  state: "on",
  connected: true,
  account: {
    issuer: RVALE.server,
    personId: "p1",
    login: "rvale",
    serverLabel: "Polaris Cloud",
  },
  accountId: "a1",
};

const accountsView = (list: ReadonlyArray<PolarisAccountView>) => ({
  storageAvailable: true,
  accounts: list,
  workspaces: {},
  signIn: null,
  failure: null,
});

const DOMAINS = {
  online: [true, false],
  userAccess: [true, false],
  view: [null, OFF, ON],
  confirmed: [true, false],
  readFailure: [null, "timed out"],
  accounts: [[], [RVALE, WORK]],
  chosenId: [null, "a2"],
  turningOn: [false, true],
} as const;

const phase = (c: {
  readonly online: boolean;
  readonly userAccess: boolean;
  readonly view: WebAppAccessView | null;
  readonly confirmed: boolean;
  readonly readFailure: string | null;
  readonly accounts: ReadonlyArray<PolarisAccountView>;
  readonly chosenId: string | null;
  readonly turningOn: boolean;
}): Phase => phaseOf({ ...c, accounts: accountsView(c.accounts), failure: null });

describe("the Web App access row", () => {
  test("the switch turns it on only with an Account the user chose, and never while offline or checking", () => {
    forEveryCombination(DOMAINS, (c) => {
      const p = phase(c);
      const canTurnOn = switchable(p, false) && p.kind !== "on";

      const expected =
        c.online &&
        c.view?.state === "off" &&
        c.userAccess &&
        !c.turningOn &&
        c.readFailure === null &&
        c.confirmed &&
        c.accounts.length > 0 &&
        c.chosenId !== null;

      expect(canTurnOn).toBe(expected);
    });
  });

  test("an Account is never chosen for the user: off without a choice asks for one", () => {
    const p = phase({ ...base, chosenId: null });

    expect(p).toEqual({ kind: "off", chosen: null, failure: null });
    expect(stateLine(p)).toBe("Off · choose an account");
  });

  test("on, it names the bound Account however this app's choice stands", () => {
    forEveryCombination({ chosenId: DOMAINS.chosenId, userAccess: [true, false] }, (c) => {
      const p = phase({ ...base, ...c, view: ON });

      expect(stateLine(p)).toBe("On · bound to @rvale");
    });
  });

  test("without user access, on stays read-only and says why", () => {
    forEveryCombination({ userAccess: [true, false] }, ({ userAccess }) => {
      const p = phase({ ...base, userAccess, view: ON });

      expect(switchable(p, false)).toBe(userAccess);
      expect(noteOf(p)).toBe(
        userAccess
          ? ANNOUNCED
          : "Only a desktop app with user access on this host can turn off Web App access."
      );
    });
  });

  test("a busy route moves nothing", () => {
    expect(switchable(phase({ ...base, view: ON }), true)).toBe(false);
    expect(switchable(phase(base), true)).toBe(false);
  });

  test("the menu offers only signed-in Accounts, Polaris Cloud's first", () => {
    const gone = { ...account("a3", "old"), signedOutAt: 1 };

    expect(bindable(accountsView([WORK, gone, RVALE])).map((a) => a.id)).toEqual(["a1", "a2"]);
  });

  test("a refusal for a missing passkey says what to do", () => {
    const p = phaseOf({
      ...base,
      accounts: accountsView([RVALE]),
      failure: { message: "Add a passkey to @rvale in Account Settings first.", passkey: true },
    });

    expect(stateLine(p)).toBe("Couldn't turn on");
  });
});

describe("the bind menu's label", () => {
  test("keeps naming the bound Account while its host is offline", () => {
    expect(triggerText({ kind: "offline", was: ON })).toBe("@rvale · Polaris Cloud");
    expect(triggerText({ kind: "offline", was: OFF })).toBeNull();
  });
});

const base = {
  online: true,
  userAccess: true,
  view: OFF,
  confirmed: true,
  readFailure: null,
  accounts: [RVALE, WORK],
  chosenId: "a1",
  turningOn: false,
} as const;
