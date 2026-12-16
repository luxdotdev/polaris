/** What an Account that can't add a passkey on its own can still do, in the README's terms. */
import { html } from "./html.ts";

export const LOCKED_TITLE = "No passkeys, and a host has been bound";

export const LOCKED_TEXT =
  "Once a host has been bound to this account, a new passkey has to be approved with one you already have, or by a desktop app with user access on one of your hosts. Your hosts still open in the Desktop App and the Mobile App.";

/** Where a person who lost every passkey starts a recovery. */
export const RECOVER_PATH = "/account/passkey/recover";

export const RECOVER_BUTTON = html`<a class="btn primary" href="${RECOVER_PATH}"
  >Recover with a desktop app</a
>`;

/** The quiet way in for someone whose passkeys exist but are all lost. */
export const LOST_LINK = html`<p class="aside">
  <a href="${RECOVER_PATH}">Lost every passkey?</a>
</p>`;
