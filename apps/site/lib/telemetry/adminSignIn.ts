import { createHash, createHmac } from "node:crypto";
import { Option, Schema } from "effect";
import { sourceForAddress, sourceIdentity } from "../../app/api/email/_lib/limiter";
import type { Fetcher } from "../log";
import {
  CALLBACK_PATH,
  cookieHeader,
  decodePending,
  gateConfigured,
  issueSession,
  lapsedSession,
  parseAllowlist,
  readCookie,
  readSession,
  safeNext,
  SESSION_COOKIE,
  SESSION_COOKIE_MAX_AGE_S,
  sessionSecret,
  sign,
  SIGN_IN_PATH,
  verified,
} from "./adminSession";
import {
  adminStore,
  isProduction,
  randomToken,
  type AdminEnv,
  type AdminStore,
} from "./adminStore";

export const SITE_ORIGIN = "https://polaris.lux.dev";

export const DEV_ORIGIN = "http://localhost:3000";

export const SIGN_IN_COOKIE = "polaris_telemetry_sign_in";

export const SIGN_IN_TTL_S = 10 * 60;

const CLOUD_ISSUER = "https://auth.polaris.lux.dev";

const WINDOW_MS = 15 * 60 * 1000;

/** No shared total here: strangers on many networks could spend it and lock an admin out. */
const LIMITS = {
  start: { source: 3, network: 10 },
  callback: { source: 6, network: 20 },
};

/** Sessions issued per window, charged only once an admin's code has been accepted. */
const SESSIONS_PER_WINDOW = 200;

type Action = keyof typeof LIMITS;

export interface SignInDeps {
  readonly env: AdminEnv;
  readonly fetch: Fetcher;
  readonly store: AdminStore | null;
  readonly now: () => number;
}

export const defaultSignInDeps = (): SignInDeps => ({
  env: process.env,
  fetch,
  store: adminStore(process.env),
  now: Date.now,
});

const siteOrigin = (env: AdminEnv) => (isProduction(env) ? SITE_ORIGIN : DEV_ORIGIN);

const issuer = (env: AdminEnv) =>
  (env.TELEMETRY_ACCOUNT_ISSUER ?? CLOUD_ISSUER).replace(/\/+$/, "");

const privateHeaders = { "cache-control": "private, no-store", "referrer-policy": "no-referrer" };

const response = (status: number, body: string | null = null) =>
  new Response(body, { status, headers: privateHeaders });

const redirect = (location: string) => {
  const result = response(303);
  result.headers.set("location", location);

  return result;
};

const windowPrefix = (action: Action, deps: SignInDeps) =>
  `polaris:telemetry:pkce:${action}:${Math.floor(deps.now() / WINDOW_MS)}`;

async function rateStatus(
  action: Action,
  request: Request,
  remoteAddress: string | undefined,
  deps: SignInDeps,
  secret: Uint8Array,
  store: AdminStore
): Promise<404 | 429 | null> {
  const source =
    sourceIdentity(request.headers, deps.env.VERCEL === "1") ??
    sourceForAddress(remoteAddress ?? "");

  if (source === undefined) return 404;

  const digest = (value: string) =>
    createHmac("sha256", secret).update(`limit.${value}`).digest("hex");

  const prefix = windowPrefix(action, deps);
  const limits = LIMITS[action];

  const counters = [
    { key: `${prefix}:${digest(source.host)}`, budget: limits.source },
    { key: `${prefix}:network:${digest(source.network)}`, budget: limits.network },
  ];

  try {
    // A refused source spends no network budget.
    for (const { key, budget } of counters) {
      if ((await store.limits.increment(key, WINDOW_MS)).count > budget) return 429;
    }

    return null;
  } catch {
    return 404;
  }
}

export async function startSignIn(request: Request, address: string | undefined, deps: SignInDeps) {
  const secret = sessionSecret(deps.env);
  const { store } = deps;

  if (
    !gateConfigured(deps.env) ||
    secret === null ||
    store === null ||
    request.headers.get("origin") !== siteOrigin(deps.env)
  )
    return response(404);

  const limited = await rateStatus("start", request, address, deps, secret, store);

  if (limited !== null)
    return response(
      limited,
      limited === 429 ? "Too many sign-in attempts. Try again in a few minutes." : null
    );

  const state = randomToken();
  const verifier = randomToken();
  const url = new URL(`${issuer(deps.env)}/sign-in`);
  url.search = new URLSearchParams({
    redirect_uri: `${siteOrigin(deps.env)}${CALLBACK_PATH}`,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();

  const next = safeNext(new URL(request.url).searchParams.get("next"));

  const pending = sign(secret, "sign-in", {
    state,
    verifier,
    expires: deps.now() + SIGN_IN_TTL_S * 1000,
    next: next ?? undefined,
  });

  const result = redirect(url.href);
  result.headers.set(
    "set-cookie",
    cookieHeader(SIGN_IN_COOKIE, pending, SIGN_IN_PATH, SIGN_IN_TTL_S)
  );

  return result;
}

const fromJson = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(schema));

const decodeToken = fromJson(Schema.Struct({ token: Schema.String }));

const decodeMe = fromJson(Schema.Struct({ personId: Schema.String }));

function callbackProof(request: Request, secret: Uint8Array, now: number) {
  const json = verified(secret, "sign-in", readCookie(request, SIGN_IN_COOKIE));

  if (json === null) return null;

  const pending = Option.getOrUndefined(decodePending(json));

  if (pending === undefined || pending.expires <= now) return null;

  const params = new URL(request.url).searchParams;
  const [state, ...states] = params.getAll("state");
  const [code, ...codes] = params.getAll("code");

  if (state !== pending.state || states.length !== 0 || !code || codes.length !== 0) return null;

  return { code, verifier: pending.verifier, next: safeNext(pending.next) ?? "/telemetry" };
}

async function accountPerson(code: string, verifier: string, deps: SignInDeps) {
  const base = issuer(deps.env);
  const options = { cache: "no-store", redirect: "error" } as const;

  const tokenResponse = await deps.fetch(`${base}/v1/sign-in/token`, {
    ...options,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, code_verifier: verifier }),
    signal: AbortSignal.timeout(5_000),
  });

  if (!tokenResponse.ok) return null;
  const { token } = decodeToken(await tokenResponse.text());

  const me = await deps.fetch(`${base}/v1/me`, {
    ...options,
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5_000),
  });

  return me.ok ? decodeMe(await me.text()).personId : null;
}

export async function finishSignIn(
  request: Request,
  address: string | undefined,
  deps: SignInDeps
) {
  const secret = sessionSecret(deps.env);
  const { store } = deps;

  if (!gateConfigured(deps.env) || secret === null || store === null) return response(404);

  const proof = callbackProof(request, secret, deps.now());

  if (proof === null) return response(404);
  const limited = await rateStatus("callback", request, address, deps, secret, store);

  if (limited !== null) return response(limited);

  const { session, status } = await completeSignIn(proof, deps, secret, store).catch(() => DENIED);
  const result = session === null ? response(status) : redirect(proof.next);
  result.headers.append("set-cookie", cookieHeader(SIGN_IN_COOKIE, "", SIGN_IN_PATH, 0));

  if (session !== null)
    result.headers.append(
      "set-cookie",
      cookieHeader(SESSION_COOKIE, session, "/telemetry", SESSION_COOKIE_MAX_AGE_S)
    );

  return result;
}

interface Completed {
  readonly status: 303 | 404 | 429;
  readonly session: string | null;
}

const DENIED: Completed = { status: 404, session: null };

async function completeSignIn(
  proof: { readonly code: string; readonly verifier: string },
  deps: SignInDeps,
  secret: Uint8Array,
  store: AdminStore
): Promise<Completed> {
  const personId = await accountPerson(proof.code, proof.verifier, deps);

  if (personId === null || !parseAllowlist(deps.env).has(personId)) return DENIED;

  const total = await store.limits.increment(`${windowPrefix("callback", deps)}:total`, WINDOW_MS);

  if (total.count > SESSIONS_PER_WINDOW) return { status: 429, session: null };

  const generation = await store.generationForSignIn();

  return { status: 303, session: issueSession(secret, personId, generation, deps.now()) };
}

export async function signOut(request: Request, deps: SignInDeps) {
  const { store } = deps;

  if (store === null || request.headers.get("origin") !== siteOrigin(deps.env))
    return response(404);
  const session = readCookie(request, SESSION_COOKIE);

  if ((await readSession(session, deps.env, deps.now(), store)) === null) {
    const lapsed = await lapsedSession(session, deps.env, deps.now(), store);

    // A lapsed session clears only its own cookie; revoking everyone takes a live one.
    return lapsed ? signedOut() : response(404);
  }

  try {
    await store.revoke();
  } catch {
    return response(503, "Could not sign out all sessions. Try again.");
  }

  return signedOut();
}

function signedOut() {
  const result = redirect(SIGN_IN_PATH);
  result.headers.append("set-cookie", cookieHeader(SESSION_COOKIE, "", "/telemetry", 0));
  result.headers.append("set-cookie", cookieHeader(SIGN_IN_COOKIE, "", SIGN_IN_PATH, 0));

  return result;
}
