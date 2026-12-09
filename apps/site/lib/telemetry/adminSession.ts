/**
 * The admin gate for the internal telemetry dashboards (ENG-1389). Sign-in runs the Account Server's
 * device flow, checks the person once with `/v1/me` against `TELEMETRY_ADMIN_PERSON_IDS`, discards
 * the Polaris Cloud token and issues the site's own HMAC-SHA256-signed session. Every request checks
 * its signature, expiry and that the person is still on the allowlist; anything else is a 404.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Option, Schema } from "effect";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import {
  memoryStore,
  readSharedStore,
  sourceIdentity,
  type LimitStore,
} from "../../app/api/email/_lib/limiter";

export type AdminEnv = Readonly<Record<string, string | undefined>>;

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export interface Admin {
  readonly personId: string;
}

export const POLARIS_CLOUD_ISSUER = "https://auth.polaris.lux.dev";

export const SESSION_COOKIE = "polaris_telemetry_session";

export const SIGN_IN_COOKIE = "polaris_telemetry_sign_in";

export const SESSION_TTL_S = 12 * 60 * 60;

/** A device code is polled for at most this long, however long the Account Server allows. */
export const SIGN_IN_TTL_S = 15 * 60;

/** The device flow's `client_id`; the Account Server doesn't restrict it. */
export const DEVICE_CLIENT_ID = "polaris-site-telemetry";

const CLOCK_SKEW_S = 60;

const MIN_SECRET_BYTES = 32;

/** Per source IP per window; polling every 5 s for a whole sign-in stays well inside `poll`. */
export const SIGN_IN_LIMITS = { windowMs: 15 * 60 * 1000, start: 10, poll: 240 } as const;

// ── Configuration ────────────────────────────────────────────────────────────────────────────────

/** Person IDs, never logins: a GitHub login can be renamed and claimed by someone else. */
export const parseAllowlist = (env: AdminEnv): ReadonlySet<string> =>
  new Set((env.TELEMETRY_ADMIN_PERSON_IDS ?? "").split(/[\s,]+/).filter((id) => id !== ""));

export const issuerOf = (env: AdminEnv): string =>
  (env.TELEMETRY_ACCOUNT_ISSUER ?? POLARIS_CLOUD_ISSUER).replace(/\/+$/, "");

const isProduction = (env: AdminEnv) => env.NODE_ENV === "production";

/** Development builds may skip sign-in with `TELEMETRY_DEV_ADMIN=1`; production never does. */
export const devAdmin = (env: AdminEnv): Admin | null =>
  !isProduction(env) && env.TELEMETRY_DEV_ADMIN === "1" ? { personId: "dev" } : null;

const developmentSecret = randomBytes(32);

/**
 * `TELEMETRY_ADMIN_SESSION_SECRET`, at least 32 characters. Without it production issues and
 * accepts no session; development signs with a per-process random key.
 */
export function sessionSecret(env: AdminEnv): Uint8Array | null {
  const secret = new TextEncoder().encode(env.TELEMETRY_ADMIN_SESSION_SECRET?.trim() ?? "");

  if (secret.byteLength >= MIN_SECRET_BYTES) return secret;

  return isProduction(env) ? null : developmentSecret;
}

/** Production's startup warning while the dashboards can't open; it names variables, never values. */
export function gateStartupWarning(env: AdminEnv): string | null {
  if (!isProduction(env)) return null;

  const missing = [
    ...(sessionSecret(env) === null
      ? [`TELEMETRY_ADMIN_SESSION_SECRET (at least ${MIN_SECRET_BYTES} bytes)`]
      : []),
    ...(parseAllowlist(env).size === 0 ? ["TELEMETRY_ADMIN_PERSON_IDS"] : []),
  ];

  if (missing.length === 0) return null;

  return `Telemetry dashboards are off and every /telemetry URL is a 404: set ${missing.join(" and ")}.`;
}

/** Whether anyone could sign in at all: a usable secret and a non-empty allowlist. */
export const gateConfigured = (env: AdminEnv): boolean =>
  sessionSecret(env) !== null && parseAllowlist(env).size > 0;

// ── Signed tokens ────────────────────────────────────────────────────────────────────────────────

type Purpose = "session" | "sign-in";

const SessionPayload = Schema.Struct({ p: Schema.String, iat: Schema.Number, exp: Schema.Number });

const SignInPayload = Schema.Struct({ d: Schema.String, exp: Schema.Number });

type Payload = typeof SessionPayload.Type | typeof SignInPayload.Type;

const mac = (secret: Uint8Array, purpose: Purpose, body: string) =>
  createHmac("sha256", secret).update(`${purpose}.${body}`).digest();

const sign = (secret: Uint8Array, purpose: Purpose, payload: Payload): string => {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");

  return `${body}.${mac(secret, purpose, body).toString("base64url")}`;
};

/** The payload's JSON when `token` carries a valid MAC for `purpose`, compared in constant time. */
const verified = (
  secret: Uint8Array,
  purpose: Purpose,
  token: string | undefined
): string | null => {
  const [body, signature, ...rest] = (token ?? "").split(".");

  if (body === undefined || signature === undefined || rest.length > 0) return null;

  const expected = mac(secret, purpose, body);
  const given = Buffer.from(signature, "base64url");

  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  return Buffer.from(body, "base64url").toString("utf8");
};

const decodeSession = Schema.decodeUnknownOption(Schema.fromJsonString(SessionPayload));

const decodeSignIn = Schema.decodeUnknownOption(Schema.fromJsonString(SignInPayload));

const nowSeconds = (now: number) => Math.floor(now / 1000);

export function issueSession(secret: Uint8Array, personId: string, now = Date.now()): string {
  const iat = nowSeconds(now);

  return sign(secret, "session", { p: personId, iat, exp: iat + SESSION_TTL_S });
}

/** The admin a session cookie names, while signed, unexpired and still on the allowlist. */
export function readSession(
  value: string | undefined,
  env: AdminEnv,
  now = Date.now()
): Admin | null {
  const secret = sessionSecret(env);
  const json = secret === null ? null : verified(secret, "session", value);
  const payload = json === null ? undefined : Option.getOrUndefined(decodeSession(json));

  if (payload === undefined) return null;

  const at = nowSeconds(now);

  const fresh =
    payload.exp > at &&
    payload.iat <= at + CLOCK_SKEW_S &&
    payload.exp - payload.iat <= SESSION_TTL_S;

  return fresh && parseAllowlist(env).has(payload.p) ? { personId: payload.p } : null;
}

// ── Cookies ──────────────────────────────────────────────────────────────────────────────────────

const cookieHeader = (name: string, value: string, path: string, maxAge: number) =>
  `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;

const readCookie = (request: Request, name: string): string | undefined =>
  (request.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);

// ── The gate ─────────────────────────────────────────────────────────────────────────────────────

/** Every dashboard layout, page and its metadata calls this first; anyone but an admin gets a 404. */
export async function requireAdmin(): Promise<Admin> {
  const dev = devAdmin(process.env);

  if (dev !== null) return dev;

  const admin = readSession((await cookies()).get(SESSION_COOKIE)?.value, process.env);

  if (admin === null) notFound();

  return admin;
}

const SIGN_IN_PATH = "/telemetry/sign-in";

/**
 * The proxy's check, before any rendering: true when `/telemetry…` must look like any unknown URL.
 * Sign-in stays visible only while the gate is configured; everything else needs a valid session.
 */
export function hideFromVisitor(
  pathname: string,
  session: string | undefined,
  env: AdminEnv,
  now = Date.now()
): boolean {
  if (devAdmin(env) !== null) return false;

  if (!gateConfigured(env)) return true;

  if (pathname === SIGN_IN_PATH || pathname.startsWith(`${SIGN_IN_PATH}/`)) return false;

  return readSession(session, env, now) === null;
}

/** The sign-in page exists only where someone could sign in, decided per request, never at build. */
export async function requireSignInAvailable(): Promise<void> {
  await connection();

  if (!gateConfigured(process.env)) notFound();
}

// ── Sign-in rate limits ──────────────────────────────────────────────────────────────────────────

export interface SignInDeps {
  readonly env: AdminEnv;
  readonly fetch: Fetcher;
  readonly store: LimitStore;
  readonly now: () => number;
}

/** Counts a sign-in request against its source's budget; a store failure refuses it. */
async function admitted(
  kind: "start" | "poll",
  request: Request,
  deps: SignInDeps,
  secret: Uint8Array
): Promise<boolean> {
  const source = sourceIdentity(request.headers, deps.env.VERCEL === "1")?.host ?? "unknown";
  const digest = createHmac("sha256", secret).update(`limit.${source}`).digest("hex");
  const window = Math.floor(deps.now() / SIGN_IN_LIMITS.windowMs);
  const key = `polaris:telemetry:sign-in:${kind}:${window}:${digest}`;

  try {
    const { count } = await deps.store.increment(key, SIGN_IN_LIMITS.windowMs);

    return count <= SIGN_IN_LIMITS[kind];
  } catch {
    return false;
  }
}

const sharedStore = readSharedStore(process.env)?.store ?? memoryStore();

export const defaultSignInDeps = (): SignInDeps => ({
  env: process.env,
  fetch,
  store: sharedStore,
  now: Date.now,
});

// ── The Account Server's device flow ─────────────────────────────────────────────────────────────

const DeviceCode = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri_complete: Schema.String,
  expires_in: Schema.Number,
  interval: Schema.optionalKey(Schema.Number),
});

const DeviceToken = Schema.Struct({ access_token: Schema.String });

const DeviceError = Schema.Struct({ error: Schema.String });

const Me = Schema.Struct({ personId: Schema.String });

const post = (fetcher: Fetcher, url: string, body: Readonly<Record<string, string>>) =>
  fetcher(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  }).catch(() => null);

const jsonDecoder =
  <A>(decode: (text: string) => Option.Option<A>) =>
  (text: string): A | undefined =>
    Option.getOrUndefined(decode(text));

const decodeDeviceCode = jsonDecoder(Schema.decodeUnknownOption(Schema.fromJsonString(DeviceCode)));

const decodeDeviceToken = jsonDecoder(
  Schema.decodeUnknownOption(Schema.fromJsonString(DeviceToken))
);

const decodeDeviceError = jsonDecoder(
  Schema.decodeUnknownOption(Schema.fromJsonString(DeviceError))
);

const decodeMe = jsonDecoder(Schema.decodeUnknownOption(Schema.fromJsonString(Me)));

/** The person behind a Polaris Cloud token, asked once; the token isn't kept. */
async function personOf(env: AdminEnv, fetcher: Fetcher, token: string): Promise<string | null> {
  const response = await fetcher(`${issuerOf(env)}/v1/me`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  }).catch(() => null);

  if (response === null || !response.ok) return null;

  return decodeMe(await response.text())?.personId ?? null;
}

type DeviceTokenResult = "pending" | "denied" | { readonly token: string };

async function deviceToken(
  env: AdminEnv,
  fetcher: Fetcher,
  deviceCode: string
): Promise<DeviceTokenResult> {
  const response = await post(fetcher, `${issuerOf(env)}/api/auth/device/token`, {
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    device_code: deviceCode,
    client_id: DEVICE_CLIENT_ID,
  });

  if (response === null) return "pending";

  const text = await response.text();

  if (!response.ok) {
    const error = decodeDeviceError(text)?.error;

    return error === "authorization_pending" || error === "slow_down" ? "pending" : "denied";
  }

  const token = decodeDeviceToken(text)?.access_token;

  return token === undefined ? "denied" : { token };
}

// ── Sign-in routes ───────────────────────────────────────────────────────────────────────────────

const empty = (status: number, setCookies: ReadonlyArray<string> = []) => {
  const headers = new Headers({ "Cache-Control": "no-store" });

  for (const cookie of setCookies) headers.append("Set-Cookie", cookie);

  return new Response(null, { status, headers });
};

const clearSignIn = cookieHeader(SIGN_IN_COOKIE, "", "/telemetry/sign-in", 0);

/**
 * POST /telemetry/sign-in/start: asks the Account Server for a device code and keeps it in a signed
 * cookie, so poll only ever polls codes this server minted. The browser gets the user code only.
 */
export async function startSignIn(request: Request, deps: SignInDeps): Promise<Response> {
  const secret = sessionSecret(deps.env);

  if (secret === null || !gateConfigured(deps.env)) return empty(404);

  if (!(await admitted("start", request, deps, secret))) return empty(429);

  const issuer = issuerOf(deps.env);

  const response = await post(deps.fetch, `${issuer}/api/auth/device/code`, {
    client_id: DEVICE_CLIENT_ID,
  });

  const body = response?.ok ? decodeDeviceCode(await response.text()) : undefined;

  const sameIssuer =
    URL.parse(body?.verification_uri_complete ?? "")?.origin === new URL(issuer).origin;

  if (body === undefined || !sameIssuer) return empty(502);

  const ttl = Math.max(1, Math.min(SIGN_IN_TTL_S, Math.floor(body.expires_in)));

  const pending = sign(secret, "sign-in", {
    d: body.device_code,
    exp: nowSeconds(deps.now()) + ttl,
  });

  return Response.json(
    {
      userCode: body.user_code,
      verificationUri: body.verification_uri_complete,
      interval: Math.max(5, body.interval ?? 5),
    },
    {
      headers: {
        "Cache-Control": "no-store",
        "Set-Cookie": cookieHeader(SIGN_IN_COOKIE, pending, "/telemetry/sign-in", ttl),
      },
    }
  );
}

/**
 * POST /telemetry/sign-in/poll: 202 while unapproved; 204 with the site session for an allowlisted
 * person; 404 for anyone else, a code this server didn't mint, or any upstream failure.
 */
export async function pollSignIn(request: Request, deps: SignInDeps): Promise<Response> {
  const secret = sessionSecret(deps.env);

  if (secret === null || !gateConfigured(deps.env)) return empty(404);

  if (!(await admitted("poll", request, deps, secret))) return empty(429);

  const json = verified(secret, "sign-in", readCookie(request, SIGN_IN_COOKIE));
  const pending = json === null ? undefined : Option.getOrUndefined(decodeSignIn(json));

  if (pending === undefined || pending.exp <= nowSeconds(deps.now()))
    return empty(404, [clearSignIn]);

  const result = await deviceToken(deps.env, deps.fetch, pending.d);

  if (result === "pending") return empty(202);

  const personId = result === "denied" ? null : await personOf(deps.env, deps.fetch, result.token);

  if (personId === null || !parseAllowlist(deps.env).has(personId))
    return empty(404, [clearSignIn]);

  return empty(204, [
    clearSignIn,
    cookieHeader(
      SESSION_COOKIE,
      issueSession(secret, personId, deps.now()),
      "/telemetry",
      SESSION_TTL_S
    ),
  ]);
}
