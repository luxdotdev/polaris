/** The rows each Account Settings page lists, with their words, from the account read. */
import { Data, Match } from "effect";
import { ageOf, countOf, dayOf, fingerprintOf, type Clock } from "./format.ts";
import type { Account, Passkey, SignIn } from "./model.ts";
import { Step } from "./state.ts";

/** What a row's button does once confirmed, and the request behind it. */
export type Act = Data.TaggedEnum<{
  RevokeSignIn: { readonly id: string };
  RevokeBrowser: { readonly id: string };
  /** This browser: its Web App key, then its own sign-in. */
  SignOutHere: { readonly browserId: string | null; readonly signInId: string | null };
  RemovePasskey: { readonly id: string };
}>;

export const Act = Data.taggedEnum<Act>();

/** A confirm in place: what happens, and the button that does it. */
export interface Confirm {
  readonly text: string;
  /** The button's accessible name, "Revoke Firefox, Linux"; it shows only the verb. */
  readonly label: string;
  /** The act can't run now; the confirm offers this way forward instead of its button. */
  readonly instead?: { readonly label: string; readonly href: string };
}

export interface Row {
  readonly key: string;
  readonly name: string;
  /** After the name, subtle: "· Web App". */
  readonly tag: string;
  readonly line: string;
  readonly button: string;
  /** Null when the button acts at once, without a confirm in place. */
  readonly confirm: Confirm | null;
  readonly act: Act;
  /** Shown once the act succeeds. */
  readonly done: string;
}

const KIND_LABEL = { desktop: "Desktop App", mobile: "Mobile App" } as const;

/** A native sign-in's device name is only its app's label, so the row names the app alone. */
const appRow = (signIn: SignIn & { kind: "desktop" | "mobile" }, clock: Clock): Row => {
  const name = KIND_LABEL[signIn.kind];

  return {
    key: `sign-in:${signIn.id}`,
    name,
    tag: "",
    line: `Signed in ${dayOf(signIn.createdAt, clock)} · last seen ${ageOf(signIn.updatedAt, clock)}`,
    button: "Revoke",
    confirm: {
      text: `This ${name} is signed out of this account and gets no new statements. It can sign in again with GitHub.`,
      label: `Revoke ${name}`,
    },
    act: Act.RevokeSignIn({ id: signIn.id }),
    done: `The ${name} is signed out.`,
  };
};

const isApp = (signIn: SignIn): signIn is SignIn & { kind: "desktop" | "mobile" } =>
  signIn.kind === "desktop" || signIn.kind === "mobile";

const browserRows = (account: Account, clock: Clock): ReadonlyArray<Row> =>
  account.browsers.map((browser) => {
    const seen =
      browser.current || browser.lastStatementAt === null
        ? ""
        : ` · last seen ${ageOf(browser.lastStatementAt, clock)}`;

    const base = {
      key: `browser:${browser.browserId}`,
      name: browser.deviceName,
      line: `Signed in ${dayOf(browser.createdAt, clock)} with a passkey${seen}`,
    };

    if (browser.current) {
      const here = account.signIns.find((signIn) => signIn.current);

      return {
        ...base,
        tag: "Web App · this browser",
        button: "Sign out",
        confirm: null,
        act: Act.SignOutHere({ browserId: browser.browserId, signInId: here?.id ?? null }),
        done: "This browser is signed out.",
      };
    }

    return {
      ...base,
      tag: "Web App",
      button: "Revoke",
      confirm: {
        text: `${browser.deviceName} can't sign in again. On your hosts it ends within 15 minutes; to cut it off now, unlink it from the Desktop App or Mobile App.`,
        label: `Revoke ${browser.deviceName}`,
      },
      act: Act.RevokeBrowser({ id: browser.browserId }),
      done: `${browser.deviceName} is revoked. On your hosts it ends within 15 minutes.`,
    };
  });

/** Devices: Desktop Apps and Mobile Apps by their sign-in, then Web App browsers by their key. */
export const deviceRows = (account: Account, clock: Clock): ReadonlyArray<Row> => [
  ...account.signIns.filter(isApp).map((signIn) => appRow(signIn, clock)),
  ...browserRows(account, clock),
];

const appsLabel = (count: number, app: string) => {
  if (count === 0) return "";

  return count === 1 ? app : `${count} ${app}s`;
};

/** "Desktop App · Mobile App · 2 browsers"; kinds with none are left out. */
export const deviceSummaryOf = (account: Account) => {
  const apps = account.signIns.filter(isApp);
  const desktop = apps.filter((signIn) => signIn.kind === "desktop").length;
  const mobile = apps.length - desktop;

  const parts = [
    appsLabel(desktop, "Desktop App"),
    appsLabel(mobile, "Mobile App"),
    account.browsers.length === 0 ? "" : countOf(account.browsers.length, "browser"),
  ];

  return parts.filter((part) => part !== "").join(" · ");
};

const passkeyLine = (passkey: Passkey, clock: Clock) =>
  `Added ${dayOf(passkey.createdAt, clock)} · ${
    passkey.lastUsedAt === null ? "never used" : `last used ${dayOf(passkey.lastUsedAt, clock)}`
  }`;

/** Where Account Settings adds a passkey to an Account that holds one. */
export const ADD_ANOTHER = "/account/passkey/new?another=1";

const LAST_PASSKEY =
  "This is your last passkey. Every browser signed in to the Web App is signed out.";

/** README: once a Host was bound, the last passkey is refused (403 LastPasskeyRequired). */
export const LAST_PASSKEY_KEPT =
  "This is your only passkey, and a host has been bound to this account, so it can't be removed. Add another passkey first, then remove this one.";

const passkeyConfirm = (account: Account, passkey: Passkey): Confirm => {
  const label = `Remove ${passkey.name}`;

  if (account.passkeys.length > 1)
    return { text: `${passkey.name} can't sign in to this account again.`, label };

  return account.hasBoundHost
    ? { text: LAST_PASSKEY_KEPT, label, instead: { label: "Add a passkey", href: ADD_ANOTHER } }
    : { text: LAST_PASSKEY, label };
};

export const passkeyRows = (account: Account, clock: Clock): ReadonlyArray<Row> =>
  account.passkeys.map((passkey) => ({
    key: `passkey:${passkey.passkeyId}`,
    name: passkey.name,
    tag: "",
    line: passkeyLine(passkey, clock),
    button: "Remove",
    confirm: passkeyConfirm(account, passkey),
    act: Act.RemovePasskey({ id: passkey.passkeyId }),
    done: `${passkey.name} is removed.`,
  }));

const signInName = (signIn: SignIn) =>
  Match.value(signIn.kind).pipe(
    Match.when("desktop", () => KIND_LABEL.desktop),
    Match.when("mobile", () => KIND_LABEL.mobile),
    Match.orElse(() => signIn.deviceName ?? "A browser")
  );

export interface SignInRow {
  readonly key: string;
  readonly name: string;
  readonly line: string;
  readonly current: boolean;
  readonly act: Act;
  readonly done: string;
}

/** Active sign-ins, this browser's first. */
export const signInRows = (account: Account, clock: Clock): ReadonlyArray<SignInRow> =>
  [...account.signIns]
    .sort((a, b) => Number(b.current) - Number(a.current))
    .map((signIn) => ({
      key: `sign-in:${signIn.id}`,
      name: signInName(signIn),
      line: `${signIn.method === "passkey" ? "Passkey" : "GitHub"} · ${dayOf(signIn.createdAt, clock)}`,
      current: signIn.current,
      act: Act.RevokeSignIn({ id: signIn.id }),
      done: `${signInName(signIn)} is signed out.`,
    }));

const HOST_COLOURS = ["#8FB0E8", "#C7A0E0", "#9FD0B4", "#E0B48F"] as const;

/** A Host's mark by its place in the list; the Account Server doesn't know the colour a Desktop App gave it. */
export const hostColourOf = (index: number) =>
  HOST_COLOURS[index % HOST_COLOURS.length] ?? HOST_COLOURS[0];

export const hostRows = (account: Account, clock: Clock) =>
  account.hosts.map((host, index) => ({
    key: `host:${host.hostId}`,
    name: host.name,
    colour: hostColourOf(index),
    line: `Bound ${dayOf(host.registeredAt, clock)} · daemon ${host.daemonVersion}${
      host.lastSeenAt === null ? " · hasn't checked in yet" : ""
    }`,
    fingerprint: fingerprintOf(host.noiseKey),
  }));

/** What a row shows for its action's step: its button, or the confirm in place. */
export type RowControls = Data.TaggedEnum<{
  Button: { readonly label: string; readonly busy: boolean };
  Confirm: Confirm & {
    /** The verb the button shows; `label` is its accessible name. */
    readonly verb: string;
    readonly busy: boolean;
    readonly refusal: string | null;
  };
}>;

export const RowControls = Data.taggedEnum<RowControls>();

const busyLabel = (button: string) =>
  Match.value(button).pipe(
    Match.when("Revoke", () => "Revoking…"),
    Match.when("Remove", () => "Removing…"),
    Match.when("Sign out", () => "Signing out…"),
    Match.orElse(() => `${button}…`)
  );

export const rowControlsOf = (row: Pick<Row, "button" | "confirm">, step: Step): RowControls => {
  const { confirm } = row;

  if (confirm === null) {
    return Match.valueTags(step, {
      Idle: () => RowControls.Button({ label: row.button, busy: false }),
      Confirming: () => RowControls.Button({ label: row.button, busy: false }),
      Working: () => RowControls.Button({ label: busyLabel(row.button), busy: true }),
      Refused: ({ reason }) =>
        RowControls.Confirm({
          text: reason,
          label: "Try again",
          verb: "Try again",
          busy: false,
          refusal: reason,
        }),
    });
  }

  return Match.valueTags(step, {
    Idle: () => RowControls.Button({ label: row.button, busy: false }),
    Confirming: () =>
      RowControls.Confirm({ ...confirm, verb: row.button, busy: false, refusal: null }),
    Working: () =>
      RowControls.Confirm({ ...confirm, verb: busyLabel(row.button), busy: true, refusal: null }),
    Refused: ({ reason }) =>
      RowControls.Confirm({ ...confirm, verb: row.button, busy: false, refusal: reason }),
  });
};
