import { createHmac, timingSafeEqual } from "node:crypto";
import { Option, Schema } from "effect";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";
import {
  adminStore,
  developmentAdminState,
  isProduction,
  storeConfigured,
  type AdminEnv,
  type AdminStore,
} from "./adminStore";

export type { AdminEnv } from "./adminStore";

export interface Admin {
  readonly personId: string;
}

export const SESSION_COOKIE = "polaris_telemetry_session";

export const SESSION_TTL_S = 12 * 60 * 60;

/** The cookie outlives its session so a lapsed admin is sent to sign-in; `exp` still bounds access. */
export const SESSION_COOKIE_MAX_AGE_S = 14 * 24 * 60 * 60;

export const SIGN_IN_PATH = "/telemetry/sign-in";

export const START_PATH = `${SIGN_IN_PATH}/start`;

export const CALLBACK_PATH = `${SIGN_IN_PATH}/callback`;

export const SIGN_OUT_PATH = "/telemetry/sign-out";

const CLOCK_SKEW_S = 60;

const MIN_SECRET_BYTES = 32;

/** Person IDs, never logins: a GitHub login can be renamed and claimed by someone else. */
export const parseAllowlist = (env: AdminEnv): ReadonlySet<string> =>
  new Set((env.TELEMETRY_ADMIN_PERSON_IDS ?? "").split(/[\s,]+/).filter((id) => id !== ""));

/** Development builds may skip sign-in with `TELEMETRY_DEV_ADMIN=1`; production never does. */
export const devAdmin = (env: AdminEnv): Admin | null =>
  !isProduction(env) && env.TELEMETRY_DEV_ADMIN === "1" ? { personId: "dev" } : null;

/**
 * `TELEMETRY_ADMIN_SESSION_SECRET`, at least 32 bytes. Without it production issues and
 * accepts no session; development signs with a per-process random key.
 */
export function sessionSecret(env: AdminEnv): Uint8Array | null {
  const secret = new TextEncoder().encode(env.TELEMETRY_ADMIN_SESSION_SECRET?.trim() ?? "");

  if (secret.byteLength >= MIN_SECRET_BYTES) return secret;

  return isProduction(env) ? null : developmentAdminState().secret;
}

/** Production's startup warning while the dashboards can't open; it names variables, never values. */
export function gateStartupWarning(env: AdminEnv): string | null {
  if (!isProduction(env)) return null;

  const missing = [
    ...(sessionSecret(env) === null
      ? [`TELEMETRY_ADMIN_SESSION_SECRET (at least ${MIN_SECRET_BYTES} bytes)`]
      : []),
    ...(parseAllowlist(env).size === 0 ? ["TELEMETRY_ADMIN_PERSON_IDS"] : []),
    ...(storeConfigured(env)
      ? []
      : [
          "KV_REST_API_URL and KV_REST_API_TOKEN (or the UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN pair)",
        ]),
  ];

  if (missing.length === 0) return null;

  return `Telemetry dashboards are off and every /telemetry URL is a 404: set ${missing.join(" and ")}.`;
}

/** Whether anyone could sign in at all: a usable secret and a non-empty allowlist. */
export const gateConfigured = (env: AdminEnv): boolean =>
  sessionSecret(env) !== null && parseAllowlist(env).size > 0 && storeConfigured(env);

type Purpose = "session" | "sign-in" | "retired";

const SessionPayload = Schema.Struct({
  p: Schema.String,
  g: Schema.String,
  iat: Schema.Number,
  exp: Schema.Number,
});

const SignInPayload = Schema.Struct({
  state: Schema.String,
  verifier: Schema.String,
  expires: Schema.Number,
  next: Schema.optional(Schema.String),
});

export const decodePending = Schema.decodeUnknownOption(Schema.fromJsonString(SignInPayload));

type SignedPayload = typeof SessionPayload.Type | typeof SignInPayload.Type;

const mac = (secret: Uint8Array, purpose: Purpose, body: string) =>
  createHmac("sha256", secret).update(`${purpose}.${body}`).digest();

export function sign(secret: Uint8Array, purpose: Purpose, payload: SignedPayload): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");

  return `${body}.${mac(secret, purpose, body).toString("base64url")}`;
}

export function verified(
  secret: Uint8Array,
  purpose: Purpose,
  token: string | undefined
): string | null {
  const [body, signature, ...rest] = (token ?? "").split(".");

  if (body === undefined || signature === undefined || rest.length > 0) return null;

  const expected = mac(secret, purpose, body);
  const given = Buffer.from(signature, "base64url");

  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  return Buffer.from(body, "base64url").toString("utf8");
}

const decodeSession = Schema.decodeUnknownOption(Schema.fromJsonString(SessionPayload));

const nowSeconds = (now: number) => Math.floor(now / 1000);

export function issueSession(
  secret: Uint8Array,
  personId: string,
  generation: string,
  now = Date.now()
): string {
  const iat = nowSeconds(now);

  return sign(secret, "session", { p: personId, g: generation, iat, exp: iat + SESSION_TTL_S });
}

type Session = typeof SessionPayload.Type;

/** A session cookie this site signed, for an allowlisted person, in the current generation. */
async function signedSession(
  value: string | undefined,
  env: AdminEnv,
  store: AdminStore | null
): Promise<Session | null> {
  const secret = sessionSecret(env);

  if (value === undefined || secret === null || store === null) return null;

  const json = verified(secret, "session", value);
  const payload = json === null ? undefined : Option.getOrUndefined(decodeSession(json));

  if (payload === undefined || !parseAllowlist(env).has(payload.p)) return null;

  if (payload.g !== (await store.generation().catch(() => null))) return null;

  return payload;
}

const wellFormed = (payload: Session, at: number) =>
  payload.iat <= at + CLOCK_SKEW_S && payload.exp - payload.iat <= SESSION_TTL_S;

/** Only a signed, unexpired and allowlisted session in the current shared generation is an admin. */
export async function readSession(
  value: string | undefined,
  env: AdminEnv,
  now = Date.now(),
  store: AdminStore | null = adminStore(env)
): Promise<Admin | null> {
  const payload = await signedSession(value, env, store);
  const at = nowSeconds(now);

  if (payload === null || payload.exp <= at || !wellFormed(payload, at)) return null;

  return { personId: payload.p };
}

/** Names a session by its signed body, the only part of a cookie that has a single spelling. */
const sessionDigest = (secret: Uint8Array, value: string) =>
  mac(secret, "retired", value.split(".")[0] ?? "").toString("base64url");

/** Ends a lapsed session and every copy of its cookie; live sessions are untouched (V-220). */
export async function retireLapsedSession(value: string, env: AdminEnv, store: AdminStore) {
  const secret = sessionSecret(env);

  if (secret === null) throw new Error("Missing telemetry session secret");

  await store.retire(sessionDigest(secret, value), SESSION_COOKIE_MAX_AGE_S * 1000);
}

async function isRetired(value: string, env: AdminEnv, store: AdminStore) {
  const secret = sessionSecret(env);

  return secret === null || (await store.retired(sessionDigest(secret, value)).catch(() => true));
}

/**
 * A session that would still be an admin's but for its age, within the cookie's lifetime, and
 * that nobody has signed out.
 */
export async function lapsedSession(
  value: string | undefined,
  env: AdminEnv,
  now = Date.now(),
  store: AdminStore | null = adminStore(env)
): Promise<boolean> {
  if (!gateConfigured(env) || value === undefined || store === null) return false;

  const payload = await signedSession(value, env, store);
  const at = nowSeconds(now);

  return (
    payload !== null &&
    payload.exp <= at &&
    at < payload.exp + SESSION_COOKIE_MAX_AGE_S &&
    wellFormed(payload, at) &&
    !(await isRetired(value, env, store))
  );
}

const NEXT_BASE = "https://next.invalid";

const MAX_NEXT_LENGTH = 512;

/** A same-site dashboard path to return to after sign-in, or null for anything else. */
export function safeNext(value: string | null | undefined): string | null {
  if (!value || value.length > MAX_NEXT_LENGTH || !value.startsWith("/")) return null;

  if (value.startsWith("//") || value.includes("\\")) return null;

  const url = URL.parse(value, NEXT_BASE);

  if (url === null || url.origin !== NEXT_BASE) return null;

  const path = url.pathname;
  const dashboard = path === "/telemetry" || path.startsWith("/telemetry/");
  const gate = path.startsWith(SIGN_IN_PATH) || path.startsWith(SIGN_OUT_PATH);

  return dashboard && !gate ? `${path}${url.search}` : null;
}

export const cookieHeader = (name: string, value: string, path: string, maxAge: number) =>
  `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

export const readCookie = (request: Request, name: string): string | undefined =>
  (request.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);

/** Layout, page and metadata share one check per render, never across requests. */
export const requireAdmin = cache(async (): Promise<Admin> => {
  const admin =
    devAdmin(process.env) ??
    (await readSession((await cookies()).get(SESSION_COOKIE)?.value, process.env));

  if (admin === null) notFound();

  return admin;
});

const publicSignIn = new Set([SIGN_IN_PATH, START_PATH, CALLBACK_PATH]);

/** The proxy checks before rendering, so the ordinary not-found page never names the dashboards. */
export async function hideFromVisitor(
  pathname: string,
  session: string | undefined,
  env: AdminEnv,
  now = Date.now(),
  store: AdminStore | null = adminStore(env)
): Promise<boolean> {
  if (publicSignIn.has(pathname)) return !gateConfigured(env);

  if (devAdmin(env) !== null) return false;

  if (!gateConfigured(env)) return true;

  return (await readSession(session, env, now, store)) === null;
}

export async function requireSignInAvailable(): Promise<void> {
  await connection();

  if (!gateConfigured(process.env)) notFound();
}
