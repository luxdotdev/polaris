/**
 * The passkey recovery page (`/account/passkey/recover`, ENG-1713) and the binding approval
 * (`/account#bindHost=…`), each a single card in every state its flow reaches.
 */
import { Match } from "effect";
import type { Bind, BindDetails } from "../flows.ts";
import { type Clock, dayOf } from "../format.ts";
import { Recovery, type Started } from "../flows.ts";
import { html, type Markup } from "./html.ts";
import { GITHUB, SETTINGS_LINK, signedOutView, solo, title } from "./solo.ts";

const button = (act: string, label: string, kind = "primary") =>
  html`<button type="button" class="btn ${kind}" data-act="${act}" data-key="">${label}</button>`;

const busy = (label: string) =>
  html`<button type="button" class="btn primary" disabled aria-busy="true">${label}</button>`;

const refusal = (reason: string | null) =>
  reason === null ? html`` : html`<p class="refusal" role="alert">${reason}</p>`;

const actions = (...parts: ReadonlyArray<Markup>) => html`<div class="actions">${parts}</div>`;

const BACK = html`<p class="aside"><a href="/account/passkeys">Back to Account Settings</a></p>`;

/** "7F3A9 C21E4": two groups of five, as the Desktop App accepts it with or without the space. */
export const spacedCode = (code: string) => `${code.slice(0, 5)} ${code.slice(5)}`;

const timeOf = (iso: string, clock: Clock) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: clock.timeZone,
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));

export const RECOVERY_CONSEQUENCES = [
  "Every passkey on this account is removed, including any you still hold.",
  "Every browser signed in to this account is signed out, this one too. The Desktop App and the Mobile App stay signed in.",
] as const;

const consequences = html`<ul class="list">
  ${RECOVERY_CONSEQUENCES.map((line) => html`<li>${line}</li>`)}
</ul>`;

const offer = (login: string | null, recovery: Recovery) =>
  html`${title(
    "Lost every passkey?",
    `A desktop app with user access on one of your hosts can approve a new passkey for ${login === null ? "this account" : `@${login}`}. Recovering does two things:`
  )}
  ${consequences}
  ${actions(
    Recovery.$is("Starting")(recovery)
      ? busy("Starting…")
      : button("recover-start", "Start a recovery"),
    refusal(Recovery.$is("Refused")(recovery) ? recovery.reason : null),
    BACK
  )}`;

const waiting = (started: Started, clock: Clock) =>
  html`${title(
      "Enter this code in the Desktop App",
      "On a computer whose desktop app has user access to one of your hosts, open Settings, then that host, and under Web App access choose Approve a passkey recovery."
    )}
    <p class="code mono" aria-label="Recovery code ${started.code.split("").join(" ")}">
      ${spacedCode(started.code)}
    </p>
    <p class="mono subtle center" role="status">
      Waiting for approval · expires ${timeOf(started.expiresAt, clock)}
    </p>
    ${actions(button("recover-cancel", "Cancel", "outline"))}`;

const startAgain = (heading: string, lede: string) =>
  html`${title(heading, lede)} ${actions(button("recover-start", "Start a new recovery"), BACK)}`;

const recoveryInner = (login: string | null, recovery: Recovery, clock: Clock): Markup =>
  Match.valueTags(recovery, {
    Offer: () => offer(login, recovery),
    Starting: () => offer(login, recovery),
    Refused: () => offer(login, recovery),
    Waiting: ({ started }) => waiting(started, clock),
    Approved: ({ reason }) =>
      html`${title(
        "Approved. Add your new passkey",
        "A desktop app approved this recovery. Adding the passkey removes every old one and signs out every browser, this one too."
      )}
      ${actions(button("recover-add", "Add the new passkey"), refusal(reason))}`,
    Adding: () =>
      html`${title(
        "Approved. Add your new passkey",
        "A desktop app approved this recovery. Adding the passkey removes every old one and signs out every browser, this one too."
      )}
      ${actions(busy("Waiting for your passkey…"))}`,
    Expired: () =>
      startAgain(
        "This code expired",
        "A recovery code lasts ten minutes. Start again for a new one."
      ),
    Used: ({ reason }) =>
      startAgain(
        "This code can't be used any more",
        reason ??
          "It was already used, or a newer recovery replaced it. Start again for a new code."
      ),
    Unavailable: () =>
      html`${title(
        "No host can approve a recovery",
        "Only a desktop app with user access on a host bound to this account can approve a new passkey, and no host is bound now. Your hosts still open in the Desktop App and the Mobile App."
      )}
      ${actions(SETTINGS_LINK)}`,
    Limited: () =>
      startAgain(
        "Too many recoveries started",
        "Three were started in the last ten minutes. Wait a few minutes, then start again."
      ),
    Recovered: () =>
      html`${title(
        "Your new passkey is ready",
        "Every old passkey was removed and every browser was signed out, this one too. Sign in with GitHub again, then use the new passkey."
      )}
      ${actions(GITHUB)}`,
    SignedOut: () => html``,
  });

export const recoverView = (
  server: string,
  login: string | null,
  recovery: Recovery,
  clock: Clock
) =>
  Recovery.$is("SignedOut")(recovery)
    ? signedOutView(server)
    : solo(server, recoveryInner(login, recovery, clock));

const details = (found: BindDetails, clock: Clock) =>
  html`<div class="well">
    <div class="field">
      <span class="subtle">Host</span><span class="strong">${found.name}</span>
    </div>
    <div class="field">
      <span class="subtle">Asked by</span><span>${found.deviceName ?? "A desktop app"}</span>
    </div>
    <div class="field">
      <span class="subtle">Signed in</span><span>${dayOf(found.signedInAt, clock)}</span>
    </div>
    <div class="field">
      <span class="subtle">Relay</span><span class="mono">${relayHostOf(found.relayUrl)}</span>
    </div>
  </div>`;

const relayHostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

const BIND_TITLE = "Approve binding a host";

const asking = (login: string | null, found: BindDetails, clock: Clock, inner: Markup) =>
  html`${title(
    BIND_TITLE,
    `A desktop app asked to open ${found.name} in the Web App for ${login === null ? "this account" : `@${login}`}. Approve only if you just turned on Web App access there.`
  )}
  ${details(found, clock)} ${inner}`;

const bindInner = (login: string | null, bind: Bind, clock: Clock): Markup =>
  Match.valueTags(bind, {
    Loading: () =>
      html`${title(BIND_TITLE, "Reading the request…")}
        <div class="well" aria-hidden="true">
          <div class="field"><div class="skeleton long"></div></div>
        </div>`,
    Asking: ({ details: found, reason }) =>
      asking(
        login,
        found,
        clock,
        actions(
          button("bind-approve", `Approve binding ${found.name}`),
          button("bind-decline", "Don't approve", "outline"),
          refusal(reason)
        )
      ),
    Approving: ({ details: found }) =>
      asking(login, found, clock, actions(busy("Waiting for your passkey…"))),
    Approved: ({ details: found }) =>
      html`${title(
        `${found.name} is approved`,
        "Go back to the Desktop App: it finishes turning on Web App access in a few seconds. You can close this tab."
      )}`,
    Declined: () =>
      html`${title(
        "Not approved",
        "Nothing was bound. Cancel in the Desktop App, or let the request lapse; it lasts five minutes."
      )}`,
    Gone: () =>
      html`${title(
        "This request is no longer open",
        "It expired or was already answered. In the Desktop App, turn Web App access on again."
      )}`,
    NoPasskey: () =>
      html`${title(
        "Approving needs a passkey",
        "This account has no passkey to approve with. Add one in Account Settings, then turn Web App access on again in the Desktop App."
      )}
      ${actions(html`<a class="btn primary" href="/account/passkeys">Passkeys</a>`)}`,
    Failed: ({ reason }) =>
      html`${title(BIND_TITLE, reason)} ${actions(button("bind-retry", "Try again"))}`,
    SignedOut: () =>
      html`${title(
        "You're signed out",
        "Sign in with GitHub, then choose Open Account Settings again in the Desktop App to come back to this request."
      )}
      ${actions(GITHUB)}`,
  });

export const bindView = (server: string, login: string | null, bind: Bind, clock: Clock) =>
  solo(server, bindInner(login, bind, clock));
