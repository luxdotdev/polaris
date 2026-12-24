import { isAPIError } from "better-auth/api";
import { Schema } from "effect";
import { GITHUB_REFUSED } from "../auth/github.ts";
import type { Auth } from "../auth/index.ts";
import type { AccountsConfig } from "../config.ts";
import type { Database } from "../db/index.ts";
import { withPendingGitHubSignIn } from "../signIn/github.ts";
import { finishPending, signInRequestOf, startPending } from "../signIn/index.ts";
import { CLIENT_ID } from "../webApp/tokens.ts";

export const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const STYLE =
  "body{font:15px/1.5 system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem}button{font:inherit;padding:.4rem .9rem;margin-right:.5rem}ul{padding:0;list-style:none}li{margin:1rem 0}.subtle{color:GrayText}";

const HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  // No form-action: Chromium applies it to the redirect after Connect, which goes to the client.
  "content-security-policy": [
    "default-src 'none'",
    `style-src 'sha256-${new Bun.CryptoHasher("sha256").update(STYLE).digest("base64")}'`,
    "img-src https:",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
};

/** The shell of every browser page outside Account Settings: no script, and never in a frame. */
export const html = (title: string, body: string, status = 200) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>`,
    { status, headers: HEADERS }
  );

const SignInResponse = Schema.Struct({ url: Schema.String });

const decodeSignIn = Schema.decodeUnknownPromise(SignInResponse);

const NONCE_COOKIE = "polaris_sign_in";

const nonceCookie = (config: AccountsConfig, value: string, maxAge: number) =>
  `${NONCE_COOKIE}=${value}; Path=/sign-in; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${
    config.origin.startsWith("https:") ? "; Secure" : ""
  }`;

const cookieOf = (request: Request, name: string) =>
  (request.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.trim().split("="))
    .find(([key]) => key === name)?.[1];

interface SignInBody {
  provider: "github";
  callbackURL: string;
  errorCallbackURL: string;
  /** A signed authorization request `mcp()` resumes after GitHub. */
  oauth_query?: string;
}

const FAILED_PATH = "/sign-in/failed";

/** Better Auth's code when the GitHub provider gave no user: GitHub was unavailable (`auth/github.ts`). */
const GITHUB_UNAVAILABLE = "unable_to_get_user_info";

/**
 * Where Try again may lead. Anyone can write the query, so only paths that start a sign-in, and
 * never with a device's code or an agent's request a stranger could have put there (V-505).
 */
const retryOf = (url: URL) => {
  switch (url.pathname) {
    case "/sign-in":
      return url.href;
    case "/api/auth/oauth2/authorize":
      return url.searchParams.get("client_id") === CLIENT_ID ? url.href : undefined;
    case "/account/sign-in":
    case "/device":
    case "/remote-agents":
      return url.origin + url.pathname;
    default:
      return undefined;
  }
};

const tryAgain = (config: AccountsConfig, again: string | null) => {
  if (again === null || !URL.canParse(again, config.origin)) return undefined;

  const url = new URL(again, config.origin);
  const retry = url.origin === config.origin ? retryOf(url) : undefined;

  return retry === undefined ? undefined : `<p><a href="${escape(retry)}">Try again</a></p>`;
};

/** What the page says, and its status: 502 when GitHub was at fault, else 400. */
const failureOf = (error: string | null) => {
  switch (error) {
    case GITHUB_UNAVAILABLE:
      return { what: "GitHub didn't answer, so you aren't signed in.", status: 502 };
    case GITHUB_REFUSED:
      return { what: "GitHub refused the request, so you aren't signed in.", status: 502 };
    default:
      return { what: "GitHub didn't sign you in.", status: 400 };
  }
};

/** `/sign-in/failed`: where Better Auth sends a browser whose GitHub sign-in didn't finish. */
const failedPage = (config: AccountsConfig, query: URLSearchParams) => {
  const { what, status } = failureOf(query.get("error"));

  const next =
    tryAgain(config, query.get("again")) ?? "<p>Start again from where you were signing in.</p>";

  return html("Can't sign in", `<p>${what}</p>${next}`, status);
};

/** Better Auth's redirect to GitHub, or undefined when it refuses a changed or expired request. */
const askBetterAuth = async (auth: Auth, request: Request, body: SignInBody) => {
  try {
    return await auth.api.signInSocial({ body, headers: request.headers, asResponse: true });
  } catch (error) {
    if (isAPIError(error) && error.statusCode < 500) return undefined;

    throw error;
  }
};

/**
 * Starts GitHub sign-in in the browser, returning to `callbackURL` on this server afterwards; with
 * `oauthQuery` (a signed authorization request), Better Auth resumes that authorization instead.
 */
export const startSignIn = async (
  auth: Auth,
  request: Request,
  callbackURL: string,
  oauthQuery?: string
) => {
  const { pathname, search } = new URL(request.url);
  const again = new URLSearchParams({ again: pathname + search });

  const body: SignInBody = {
    provider: "github",
    callbackURL,
    errorCallbackURL: `${FAILED_PATH}?${again.toString()}`,
  };

  if (oauthQuery !== undefined) body.oauth_query = oauthQuery;

  const started = await askBetterAuth(auth, request, body);

  if (started === undefined)
    return html(
      "Can't sign in",
      "<p>This sign-in link has expired or was changed. Start again from where you were signing in.</p>",
      400
    );

  const { url } = await decodeSignIn(await started.json());
  const headers = new Headers({ location: url, "cache-control": "no-store" });

  for (const cookie of started.headers.getSetCookie()) headers.append("set-cookie", cookie);

  return new Response(null, { status: 302, headers });
};

const cantSignIn = () =>
  html("Can't sign in", "<p>Sign-in didn't finish. Start again from Polaris.</p>", 400);

/** `/sign-in`: records a pending sign-in bound to this browser, then always asks GitHub. */
const beginSignIn = async (config: AccountsConfig, auth: Auth, db: Database, request: Request) => {
  const wanted = signInRequestOf(new URL(request.url).searchParams, config);

  if (wanted === undefined) {
    return html("Can't sign in", "<p>This sign-in link isn't from a Polaris app.</p>", 400);
  }

  const pending = await startPending(db, wanted);

  const started = await withPendingGitHubSignIn(pending, () =>
    startSignIn(auth, request, "/sign-in/done")
  );

  started.headers.append(
    "set-cookie",
    nonceCookie(config, `${pending.id}.${pending.browserSecret}`, 600)
  );

  return started;
};

/** `/sign-in/done`: GitHub signed this browser in; hand the device a one-use code, never a token. */
const finishSignIn = async (config: AccountsConfig, auth: Auth, db: Database, request: Request) => {
  if (request.headers.has("authorization")) return cantSignIn();

  const [id, browserSecret] = (cookieOf(request, NONCE_COOKIE) ?? "").split(".");

  if (!id || !browserSecret) return cantSignIn();

  const session = await auth.api.getSession({
    headers: new Headers({ cookie: request.headers.get("cookie") ?? "" }),
    query: { disableCookieCache: true, disableRefresh: true },
  });

  if (session === null) return cantSignIn();

  const finished = await finishPending(
    db,
    { id, browserSecret },
    { userId: session.user.id, sessionId: session.session.id }
  );

  if (finished === undefined) return cantSignIn();
  const back = new URL(finished.redirectUri);
  back.searchParams.set("code", finished.code);
  back.searchParams.set("state", finished.state);

  return new Response(null, {
    status: 302,
    headers: {
      location: back.toString(),
      "cache-control": "no-store",
      "set-cookie": nonceCookie(config, "", 0),
    },
  });
};

/**
 * The browser pages: `/sign-in` signs a device in with GitHub and hands its redirect a one-use
 * authorization code (RFC 8252, PKCE); `/device` approves a device-flow code.
 */
export const pages =
  (config: AccountsConfig, auth: Auth, db: Database) => async (request: Request) => {
    switch (new URL(request.url).pathname) {
      case "/sign-in":
        return beginSignIn(config, auth, db, request);
      case "/sign-in/done":
        return finishSignIn(config, auth, db, request);
      case FAILED_PATH:
        return failedPage(config, new URL(request.url).searchParams);
      case "/device":
        return devicePage(config, auth, request, new URL(request.url));
      default:
        return undefined;
    }
  };

const devicePage = async (config: AccountsConfig, auth: Auth, request: Request, url: URL) => {
  const userCode = (url.searchParams.get("user_code") ?? "").trim().toUpperCase();

  if (userCode === "") {
    return html(
      "Connect a device",
      `<h1>Connect a device</h1><form method="get"><p><label>Code shown on your device <input name="user_code" autofocus autocomplete="off"></label></p><button>Continue</button></form>`
    );
  }

  const session = await auth.api.getSession({ headers: request.headers });

  if (session === null)
    return startSignIn(auth, request, `/device?user_code=${encodeURIComponent(userCode)}`);

  if (request.method === "POST") {
    if (request.headers.get("origin") !== config.origin)
      return html("Not allowed", "<p>Not allowed.</p>", 403);
    const action = new URLSearchParams(await request.text()).get("action");
    const body = { userCode };

    const result =
      action === "approve"
        ? await auth.api.deviceApprove({ body, headers: request.headers, asResponse: true })
        : await auth.api.deviceDeny({ body, headers: request.headers, asResponse: true });

    if (!result.ok)
      return html("Can't connect", "<p>That code has expired or was already used.</p>", 400);

    return html(
      action === "approve" ? "Device connected" : "Device refused",
      action === "approve"
        ? "<p>Your device is signed in. You can close this page.</p>"
        : "<p>The device wasn't signed in.</p>"
    );
  }

  const verified = await auth.api.deviceVerify({
    query: { user_code: userCode },
    headers: request.headers,
    asResponse: true,
  });

  if (!verified.ok)
    return html("Can't connect", "<p>That code has expired or was already used.</p>", 400);

  return html(
    "Connect a device",
    `<h1>Sign in a device as @${escape(session.user.login)}?</h1><p>Code <strong>${escape(userCode)}</strong>. Only continue if this code is on a device you are setting up.</p><form method="post"><button name="action" value="approve">Sign in device</button><button name="action" value="deny">Refuse</button></form>`
  );
};
