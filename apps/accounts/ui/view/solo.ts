/**
 * The single-card pages around Account Settings: create with GitHub, add a passkey, the passkey
 * step a sign-in asks for, and signed out.
 */
import { Data, Match } from "effect";
import { addPasskeyPath } from "../route.ts";
import { html, type Markup } from "./html.ts";
import { LOCKED_TEXT, LOCKED_TITLE, LOST_LINK, RECOVER_BUTTON } from "./locked.ts";
import { star } from "./parts.ts";

/** One passkey ceremony: adding one, or proving one for a step-up. */
export type Ceremony = Data.TaggedEnum<{
  Idle: Record<never, never>;
  /** The browser's passkey sheet is up. */
  Waiting: Record<never, never>;
  Failed: { readonly reason: string };
  /** A step-up on an Account with no passkey: add one first. */
  NoPasskey: Record<never, never>;
  /** No passkey, and a Host was bound once: a new passkey needs an old one (README). */
  Locked: Record<never, never>;
}>;

export const Ceremony = Data.taggedEnum<Ceremony>();

type StepName = "github" | "passkey" | "settings";

const STEPS: ReadonlyArray<readonly [StepName, string]> = [
  ["github", "GitHub"],
  ["passkey", "Passkey"],
  ["settings", "Account Settings"],
];

const steps = (now: StepName) => {
  const at = STEPS.findIndex(([name]) => name === now);

  return html`<ol class="steps mono" aria-label="Steps">
    ${STEPS.map(([, label], i) =>
      i < at
        ? html`<li class="done">✓ ${label}</li>`
        : html`<li
            class="${i === at ? "now" : ""}"
            ${i === at ? html` aria-current="step"` : html``}
          >
            ${i + 1} ${label}
          </li>`
    )}
  </ol>`;
};

export const solo = (server: string, inner: Markup) =>
  html`<main class="solo">
    <div class="solo-card">${star(28)}${inner}</div>
    <p class="foot mono">Account Server · ${server}</p>
  </main>`;

export const title = (heading: string, lede: string) =>
  html`<div>
    <h1>${heading}</h1>
    <p class="lede">${lede}</p>
  </div>`;

export const GITHUB = html`<a class="btn primary" href="/account/sign-in"
  ><span class="gh" aria-hidden="true"></span>Continue with GitHub</a
>`;

export const createView = (server: string) =>
  solo(
    server,
    html`${title("Create a Polaris account", `On ${server}. You'll add a passkey next; opening your hosts in a browser needs one.`)}
      <div class="actions">
        ${GITHUB}
        <p class="aside">
          Already have one? <a href="/account/sign-in">Sign in with GitHub</a> to open Account
          Settings
        </p>
      </div>
      ${steps("github")}`
  );

export const SETTINGS_LINK = html`<a class="btn outline" href="/account/profile"
  >Account Settings</a
>`;

const ceremonyButton = (
  ceremony: Ceremony,
  idle: string,
  waiting: string,
  resume: string | null = null
) =>
  Match.valueTags(ceremony, {
    Waiting: () =>
      html`<button type="button" class="btn primary" disabled aria-busy="true">${waiting}</button>`,
    Idle: () =>
      html`<button type="button" class="btn primary" data-act="ceremony">${idle}</button>`,
    Failed: () =>
      html`<button type="button" class="btn primary" data-act="ceremony">Try again</button>`,
    NoPasskey: () =>
      html`<a class="btn primary" href="${addPasskeyPath(resume)}">Add a passkey</a>`,
    Locked: () => SETTINGS_LINK,
  });

const refusalOf = (ceremony: Ceremony) =>
  Match.valueTags(ceremony, {
    Failed: ({ reason }) => html`<p class="refusal" role="alert">${reason}</p>`,
    Idle: () => html``,
    Waiting: () => html``,
    NoPasskey: () => html``,
    Locked: () => html``,
  });

const LOCKED_ACTIONS = html`<div class="actions">${RECOVER_BUTTON}${SETTINGS_LINK}</div>`;

const lockedView = (server: string) =>
  solo(server, html`${title(LOCKED_TITLE, LOCKED_TEXT)} ${LOCKED_ACTIONS}`);

export const addPasskeyView = (server: string, login: string | null, ceremony: Ceremony) =>
  Ceremony.$is("Locked")(ceremony)
    ? lockedView(server)
    : solo(
        server,
        html`${title(
            "Add a passkey",
            `${login === null ? "Signed in" : `Signed in as @${login}`} through GitHub. Opening your hosts in the Web App needs a passkey; GitHub sign-in alone can't.`
          )}
          <div class="actions">
            ${ceremonyButton(ceremony, "Add a passkey", "Waiting for your passkey…")}${refusalOf(ceremony)}
            <p class="aside">
              <a href="/account/profile">Not now: you can add one in Account Settings</a>
            </p>
          </div>
          ${steps("passkey")}`
      );

/** The step a Web App sign-in asks for (`acr_values=urn:polaris:acr:passkey`). */
export const stepUpView = (server: string, ceremony: Ceremony, resume: string) =>
  solo(
    server,
    Match.valueTags(ceremony, {
      NoPasskey: () =>
        html`${title("Add a passkey first", "Opening your hosts in the Web App needs a passkey, and this account has none yet. You'll come back to this sign-in once it's added.")}
          <div class="actions">${ceremonyButton(ceremony, "", "", resume)}</div>`,
      Locked: () => html`${title(LOCKED_TITLE, LOCKED_TEXT)} ${LOCKED_ACTIONS}`,
      Idle: () => stepUp(ceremony),
      Waiting: () => stepUp(ceremony),
      Failed: () => stepUp(ceremony),
    })
  );

const stepUp = (ceremony: Ceremony) =>
  html`${title("Use your passkey", "The Web App opens your hosts only after a passkey. GitHub sign-in alone can't.")}
    <div class="actions">
      ${ceremonyButton(ceremony, "Use your passkey", "Waiting for your passkey…")}${refusalOf(ceremony)}
      ${LOST_LINK}
    </div>
    ${steps("passkey")}`;

export const signedOutView = (server: string) =>
  solo(
    server,
    html`${title("You're signed out", "This browser isn't signed in to your account any more. Your hosts and passkeys are as you left them.")}
      <div class="actions">${GITHUB}</div>`
  );
