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

export interface Row {
  readonly key: string;
  readonly name: string;
  /** After the name, subtle: "· Desktop App". */
  readonly tag: string;
  readonly line: string;
  readonly button: string;
  /** Null when the button acts at once, without a confirm in place. */
  readonly confirm: { readonly text: string; readonly label: string } | null;
  readonly act: Act;
  /** Shown once the act succeeds. */
  readonly done: string;
}

const KIND_LABEL = { desktop: "Desktop App", mobile: "Mobile App" } as const;

const appRow = (signIn: SignIn & { kind: "desktop" | "mobile" }, clock: Clock): Row => {
  const name = signIn.deviceName ?? KIND_LABEL[signIn.kind];

  return {
    key: `sign-in:${signIn.id}`,
    name,
    tag: signIn.deviceName === null ? "" : KIND_LABEL[signIn.kind],
    line: `Signed in ${dayOf(signIn.createdAt, clock)} · last seen ${ageOf(signIn.updatedAt, clock)}`,
    button: "Revoke",
    confirm: {
      text: `${name} is signed out of this account and gets no new statements. It can sign in again with GitHub.`,
      label: `Revoke ${name}`,
    },
    act: Act.RevokeSignIn({ id: signIn.id }),
    done: `${name} is signed out.`,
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

const LAST_PASSKEY =
  "This is your last passkey. Every browser signed in to the Web App is signed out, and your bound hosts admit no one until you add another.";

export const passkeyRows = (account: Account, clock: Clock): ReadonlyArray<Row> =>
  account.passkeys.map((passkey) => ({
    key: `passkey:${passkey.passkeyId}`,
    name: passkey.name,
    tag: "",
    line: passkeyLine(passkey, clock),
    button: "Remove",
    confirm: {
      text:
        account.passkeys.length === 1
          ? LAST_PASSKEY
          : `${passkey.name} can't sign in to this account again.`,
      label: `Remove ${passkey.name}`,
    },
    act: Act.RemovePasskey({ id: passkey.passkeyId }),
    done: `${passkey.name} is removed.`,
  }));

const signInName = (signIn: SignIn) =>
  Match.value(signIn.kind).pipe(
    Match.when("desktop", () => `${signIn.deviceName ?? "Mac"} · Desktop App`),
    Match.when("mobile", () => `${signIn.deviceName ?? "iPhone"} · Mobile App`),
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
  Confirm: {
    readonly text: string;
    readonly label: string;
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
        RowControls.Confirm({ text: reason, label: "Try again", busy: false, refusal: reason }),
    });
  }

  return Match.valueTags(step, {
    Idle: () => RowControls.Button({ label: row.button, busy: false }),
    Confirming: () => RowControls.Confirm({ ...confirm, busy: false, refusal: null }),
    Working: () =>
      RowControls.Confirm({ ...confirm, label: busyLabel(row.button), busy: true, refusal: null }),
    Refused: ({ reason }) => RowControls.Confirm({ ...confirm, busy: false, refusal: reason }),
  });
};
