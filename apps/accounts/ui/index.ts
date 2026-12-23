/**
 * Account Settings as the Account Server serves it (ENG-1702): one document per page, painted
 * loading on the server, then filled by `/account/app.js` from `GET /v1/account`.
 */
import { Match } from "effect";
import { clientBundle } from "./bundle.ts" with { type: "macro" };
import { Bind } from "./flows.ts";
import { Recovery } from "./flows.ts";
import { renderScreen, type Screen } from "./render.ts";
import { Page, pageOf, serverLabelOf } from "./route.ts";
import { initial } from "./state.ts";
import { escape } from "./view/html.ts";
import { Ceremony } from "./view/solo.ts";
import { STYLE } from "./view/style.ts";

export interface AccountUiOptions {
  /** The issuer, exactly `BETTER_AUTH_URL`. */
  readonly origin: string;
}

/** The client, bundled when the server is built (or first run from source). */
const CLIENT_JS = clientBundle();

const styleHash = new Bun.CryptoHasher("sha256").update(STYLE).digest("base64");

const HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "content-security-policy": [
    "default-src 'none'",
    "script-src 'self'",
    `style-src 'sha256-${styleHash}'`,
    "img-src https:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "),
};

const PAGE_TITLES = {
  profile: "Profile",
  passkeys: "Passkeys",
  devices: "Devices",
  hosts: "Hosts",
  "sign-ins": "Sign-ins",
} as const;

const titleOf = (page: Page) =>
  Match.valueTags(page, {
    Settings: ({ page }) => `${PAGE_TITLES[page]} · Account Settings`,
    Create: () => "Create a Polaris account",
    AddPasskey: () => "Add a passkey",
    StepUp: () => "Use your passkey",
    Recover: () => "Recover with a Desktop App",
    BindHost: () => "Approve binding a host",
  });

/** `?theme=light|dark` pins a theme (screenshots, a preference); otherwise the system's. */
const themeOf = (url: URL) => {
  const theme = url.searchParams.get("theme");

  return theme === "light" || theme === "dark" ? theme : null;
};

/** The page's first paint: loading, unless a preview hands in the screen to show. */
export const documentOf = (url: URL, page: Page, server: string, screen?: Screen) => {
  const theme = themeOf(url);

  const first = renderScreen(
    screen ?? {
      page,
      server,
      clock: { now: new Date() },
      state: initial,
      ceremony: Ceremony.Idle(),
      recovery: Recovery.Offer(),
      bind: Bind.Loading(),
    }
  );

  return `<!doctype html><html lang="en"${theme === null ? "" : ` data-theme="${theme}"`}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(titleOf(page))}</title><style>${STYLE}</style><script type="module" src="/account/app.js"></script></head><body><div id="app" data-server="${escape(server)}">${first.text}</div></body></html>`;
};

/**
 * Answers Account Settings' GETs, or undefined for anything else under `/account` (the server's
 * own routes, such as `/account/sign-in`). It never reads the database: the client asks `/v1`.
 */
export const accountUi = async (
  request: Request,
  options: AccountUiOptions
): Promise<Response | undefined> => {
  if (request.method !== "GET" && request.method !== "HEAD") return undefined;
  const url = new URL(request.url);

  if (url.pathname === "/account/app.js") {
    return new Response(CLIENT_JS, {
      headers: {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-cache",
        "x-content-type-options": "nosniff",
      },
    });
  }

  const page = pageOf(url);

  if (page === undefined) return undefined;

  return new Response(documentOf(url, page, serverLabelOf(options.origin)), { headers: HEADERS });
};
