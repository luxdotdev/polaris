/** Account Settings' pages: the nav and identity, then Profile, Passkeys, Devices, Hosts, Sign-ins. */
import { Match } from "effect";
import type { Clock } from "../format.ts";
import type { Account } from "../model.ts";
import {
  ADD_ANOTHER,
  deviceRows,
  deviceSummaryOf,
  hostRows,
  passkeyRows,
  signInRows,
  type SignInRow,
} from "../rows.ts";
import { stepOf, type State, type Step } from "../state.ts";
import { html, type Markup } from "./html.ts";
import {
  actButton,
  actionRow,
  card,
  emptyWell,
  loadingWell,
  notice,
  pageHead,
  star,
  well,
} from "./parts.ts";
import { LOCKED_TEXT, LOCKED_TITLE, LOST_LINK, RECOVER_BUTTON } from "./locked.ts";

export const SETTINGS_PAGES = ["profile", "passkeys", "devices", "hosts", "sign-ins"] as const;

export type SettingsPage = (typeof SETTINGS_PAGES)[number];

const NAV: ReadonlyArray<readonly [SettingsPage, string]> = [
  ["profile", "Profile"],
  ["passkeys", "Passkeys"],
  ["devices", "Devices"],
  ["hosts", "Hosts"],
  ["sign-ins", "Sign-ins"],
];

export interface SettingsContext {
  readonly page: SettingsPage;
  readonly state: State;
  readonly clock: Clock;
  /** "Polaris Cloud", or a self-hosted server's host name. */
  readonly server: string;
}

const identity = (account: Account | null, server: string) => {
  if (account === null) {
    return html`<div class="identity" aria-hidden="true">
      <div class="avatar"></div>
      <div class="row-text"><div class="skeleton long"></div></div>
    </div>`;
  }

  return html`<div class="identity">
    ${
      account.avatarUrl === null
        ? html`<div class="avatar"></div>`
        : html`<img
            class="avatar"
            src="${account.avatarUrl}"
            alt=""
            referrerpolicy="no-referrer"
          />`
    }
    <div>
      <div class="who">${account.name ?? account.login}</div>
      <div class="subtle">@${account.login} · ${server}</div>
    </div>
  </div>`;
};

/** The sidebar's Sign out: pending while it runs, and a refusal said beside a Try again. */
const signOut = (step: Step) =>
  Match.valueTags(step, {
    Working: () =>
      html`<button type="button" class="nav-item nav-out" disabled aria-busy="true">
        Signing out…
      </button>`,
    Refused: ({ reason }) =>
      html`<p class="refusal nav-refusal" role="alert">${reason}</p>
        <button type="button" class="nav-item nav-out" data-act="run" data-key="here">
          Try again
        </button>`,
    Idle: () =>
      html`<button type="button" class="nav-item nav-out" data-act="run" data-key="here">
        Sign out
      </button>`,
    Confirming: () =>
      html`<button type="button" class="nav-item nav-out" data-act="run" data-key="here">
        Sign out
      </button>`,
  });

const nav = (page: SettingsPage, account: Account | null, server: string, out: Step) => html`<nav
  class="nav"
  aria-label="Account Settings"
>
  <div class="brand">${star(16)}Account Settings</div>
  ${identity(account, server)}
  ${NAV.map(
    ([id, label]) =>
      html`<a
        class="nav-item"
        href="/account/${id}"
        ${id === page ? html` aria-current="page"` : html``}
        >${label}</a
      >`
  )}
  <div class="nav-spacer"></div>
  ${signOut(out)}
</nav>`;

const HEADS: Record<SettingsPage, readonly [string, string]> = {
  profile: [
    "Profile",
    "Who this account is. GitHub vouches for it; your passkeys open your hosts.",
  ],
  passkeys: [
    "Passkeys",
    "Opening your hosts in the Web App needs a passkey; GitHub sign-in alone can't.",
  ],
  devices: [
    "Devices",
    "Everything signed in to this account. Revoking one stops its sign-ins here.",
  ],
  hosts: [
    "Hosts",
    "Hosts bound to this account for Web App access from the Desktop App. The Web App lists these, and only these.",
  ],
  "sign-ins": ["Sign-ins", "Every place this account is signed in on this server."],
};

const LOADING_CARD: Record<SettingsPage, string> = {
  profile: "GitHub",
  passkeys: "Passkeys",
  devices: "Devices",
  hosts: "Bound for Web App access",
  "sign-ins": "Active sign-ins",
};

const failedCard = () =>
  card({
    title: "Couldn't read your account",
    body: emptyWell(
      "This server didn't answer",
      "Nothing changed. Try again in a moment.",
      actButton("run", "reload", "Try again", "outline")
    ),
  });

const profile = (account: Account) =>
  card({
    title: "GitHub",
    aside: "Refreshed at every sign-in",
    body: well([
      html`<div class="field">
        <span class="subtle">Login</span><span>@${account.login}</span>
      </div>`,
      html`<div class="field">
        <span class="subtle">Name</span><span>${account.name ?? "None on GitHub"}</span>
      </div>`,
      html`<div class="field">
        <span class="subtle">Passkeys</span
        ><a href="/account/passkeys"
          >${account.passkeys.length === 0 ? "None yet" : `${account.passkeys.length}`}</a
        >
      </div>`,
    ]),
    foot: "Your name and picture come from GitHub. Change them there.",
  });

const addLink = (href: string) => html`<a class="btn outline" href="${href}">Add a passkey</a>`;

const passkeys = (account: Account, context: SettingsContext) => {
  const rows = passkeyRows(account, context.clock);
  const locked = rows.length === 0 && account.hasBoundHost;

  const listed = well(rows.map((row) => actionRow(row, stepOf(context.state, row.key))));

  const body =
    rows.length > 0
      ? account.hasBoundHost
        ? html`${listed}${LOST_LINK}`
        : listed
      : locked
        ? emptyWell(LOCKED_TITLE, LOCKED_TEXT, RECOVER_BUTTON)
        : emptyWell(
            "No passkeys yet",
            "Add one to open your hosts in the Web App. It's saved by your browser or password manager.",
            addLink("/account/passkey/new")
          );

  return card({
    title: "Passkeys",
    aside: rows.length === 0 ? "" : addLink(ADD_ANOTHER),
    body,
    foot:
      rows.length === 0
        ? undefined
        : account.hasBoundHost
          ? "Adding or removing a passkey asks for one you have. Since a host has been bound, the last one stays until you add another."
          : "Adding or removing a passkey asks for one you have. Removing the last one signs out every Web App browser.",
  });
};

const devices = (account: Account, context: SettingsContext) => {
  const rows = deviceRows(account, context.clock);

  return card({
    title: rows.length === 1 ? "1 device" : `${rows.length} devices`,
    aside: deviceSummaryOf(account),
    body:
      rows.length === 0
        ? emptyWell(
            "Nothing else is signed in",
            "Sign in from the Desktop App, the Mobile App or the Web App and it shows here."
          )
        : well(rows.map((row) => actionRow(row, stepOf(context.state, row.key)))),
    foot: "A browser unused for 14 days signs out by itself.",
  });
};

const hosts = (account: Account, context: SettingsContext) => {
  const rows = hostRows(account, context.clock);

  return card({
    title: "Bound for Web App access",
    aside: rows.length === 1 ? "1 host" : `${rows.length} hosts`,
    body:
      rows.length === 0
        ? emptyWell(
            "No hosts bound",
            "Turn on Web App access for a host in the Desktop App, under Settings › Hosts › Remote access."
          )
        : well(
            rows.map(
              (row) =>
                html`<div class="row">
                  <div class="row-main">
                    <svg class="mark" viewBox="0 0 8 8" aria-hidden="true">
                      <rect width="8" height="8" rx="2" fill="${row.colour}" />
                    </svg>
                    <div class="row-text">
                      <div class="row-name">${row.name}</div>
                      <div class="row-line">${row.line}</div>
                    </div>
                    <span class="key mono" title="The host's key">${row.fingerprint}</span>
                  </div>
                </div>`
            )
          ),
    foot:
      rows.length === 0
        ? undefined
        : "To stop a host admitting browsers, turn off its Web App access in the Desktop App, under Settings › Hosts › Remote access. That cuts it off at once and takes it off this list. The mono line is the host's key.",
  });
};

const signInRow = (row: SignInRow, context: SettingsContext) => {
  const step = stepOf(context.state, row.key);

  const end = row.current
    ? html`<span class="kicker mono">This browser</span>`
    : Match.valueTags(step, {
        Working: () => actButton("run", row.key, "Signing out…", "text", true),
        Refused: () => actButton("run", row.key, "Try again", "text"),
        Idle: () => actButton("run", row.key, "Sign out", "text"),
        Confirming: () => actButton("run", row.key, "Sign out", "text"),
      });

  const refusal = Match.valueTags(step, {
    Refused: ({ reason }) => html`<p class="refusal" role="alert">${reason}</p>`,
    Idle: () => html``,
    Confirming: () => html``,
    Working: () => html``,
  });

  return html`<div class="row compact">
    <div class="signin">
      <div class="row-name">${row.name}</div>
      <div class="row-line">${row.line}</div>
      ${end}
    </div>
    ${refusal}
  </div>`;
};

const signIns = (account: Account, context: SettingsContext) => {
  const rows = signInRows(account, context.clock);
  const others = rows.some((row) => !row.current);
  const step = stepOf(context.state, "others");

  return card({
    title: "Active sign-ins",
    aside: others
      ? actButton(
          "run",
          "others",
          Match.valueTags(step, {
            Working: () => "Signing out…",
            Refused: () => "Try again",
            Idle: () => "Sign out everywhere else",
            Confirming: () => "Sign out everywhere else",
          }),
          "outline",
          Match.valueTags(step, {
            Working: () => true,
            Refused: () => false,
            Idle: () => false,
            Confirming: () => false,
          })
        )
      : "Only here",
    body: well(rows.map((row) => signInRow(row, context))),
  });
};

const ready = (account: Account, context: SettingsContext): Markup =>
  Match.value(context.page).pipe(
    Match.when("profile", () => profile(account)),
    Match.when("passkeys", () => passkeys(account, context)),
    Match.when("devices", () => devices(account, context)),
    Match.when("hosts", () => html`${hosts(account, context)}${signIns(account, context)}`),
    Match.when("sign-ins", () => signIns(account, context)),
    Match.exhaustive
  );

const body = (context: SettingsContext): Markup =>
  Match.valueTags(context.state.load, {
    Loading: () => card({ title: LOADING_CARD[context.page], body: loadingWell(3) }),
    Failed: () => failedCard(),
    SignedOut: () => html``,
    Ready: ({ account }) => ready(account, context),
  });

export const settingsView = (context: SettingsContext) => {
  const { load } = context.state;

  const account = Match.valueTags(load, {
    Ready: ({ account }) => account,
    Loading: () => null,
    Failed: () => null,
    SignedOut: () => null,
  });

  const [title, lede] = HEADS[context.page];

  return html`<div class="settings">
    ${nav(context.page, account, context.server, stepOf(context.state, "here"))}
    <main class="panel">
      <div class="page">
        ${pageHead(title, lede)}${notice(context.state.notice)}${body(context)}
      </div>
    </main>
  </div>`;
};
