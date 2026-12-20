import { and, eq, gt, lt } from "drizzle-orm";
import { webGrant } from "../db/schema.ts";
import { startSignIn } from "../server/pages.ts";
import { CODE_TTL_MS, SIGN_IN_TTL_MS } from "../signIn/index.ts";
import {
  digest,
  error,
  oauthError,
  opaque,
  redirect,
  sessionOf,
  type WebContext,
} from "./context.ts";
import { CLIENT_ID, PASSKEY_ACR } from "./tokens.ts";

export const scopes = ["openid", "profile", "offline_access", "web-app"];

export const uniqueParameters = (query: URLSearchParams) => {
  const seen = new Set<string>();

  for (const [key, value] of query) {
    if (seen.has(key) || value.includes("\0")) return false;
    seen.add(key);
  }

  return true;
};

const readAuthorization = (ctx: WebContext, query: URLSearchParams) => {
  const redirectUri = query.get("redirect_uri");
  const challenge = query.get("code_challenge") ?? "";
  const scope = query.get("scope") ?? "";
  const requested = scope.split(" ");
  const acr = query.get("acr_values");
  const age = query.get("max_age");

  if (
    !uniqueParameters(query) ||
    query.get("response_type") !== "code" ||
    query.get("client_id") !== CLIENT_ID
  )
    return undefined;

  if (
    !redirectUri ||
    !ctx.config.webApp.origins.some((origin) => redirectUri === `${origin}/api/auth/callback`)
  )
    return undefined;

  if (
    query.get("resource") !== ctx.config.origin ||
    !requested.includes("web-app") ||
    !requested.includes("openid") ||
    requested.some((s) => !scopes.includes(s))
  )
    return undefined;

  if (query.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge))
    return undefined;

  if ((acr !== null && acr !== PASSKEY_ACR) || (age !== null && !/^\d{1,10}$/.test(age)))
    return undefined;

  return {
    redirectUri,
    scope,
    challenge,
    nonce: query.get("nonce"),
    state: query.get("state") ?? "",
  };
};

const callback = (
  grant: Pick<typeof webGrant.$inferSelect, "redirectUri" | "state">,
  code: string
) => {
  const back = new URL(grant.redirectUri);
  back.searchParams.set("code", code);

  if (grant.state) back.searchParams.set("state", grant.state);

  return back.toString();
};

/** Only this registered client skips consent. The GitHub callback rechecks all request parameters. */
export const authorize = async (ctx: WebContext, request: Request, url: URL) => {
  const params = readAuthorization(ctx, url.searchParams);

  if (!params || request.headers.has("authorization")) return oauthError("invalid_request");
  const current = await sessionOf(ctx, request);
  const stepUp = url.searchParams.has("acr_values");
  const maxAge = url.searchParams.get("max_age");

  if (
    !current ||
    (!stepUp &&
      maxAge !== null &&
      Date.now() - current.createdAt.getTime() >= Number(maxAge) * 1000)
  ) {
    if (!stepUp) url.searchParams.delete("max_age");

    return startSignIn(ctx.auth, request, url.pathname + url.search);
  }

  const value = opaque();
  await ctx.db.delete(webGrant).where(lt(webGrant.expiresAt, new Date()));
  await ctx.db.insert(webGrant).values({
    ...params,
    hash: digest(value),
    sessionId: current.sessionId,
    kind: stepUp ? "assertion" : "code",
    expiresAt: new Date(Date.now() + (stepUp ? SIGN_IN_TTL_MS : CODE_TTL_MS)),
    authTime: Math.floor(current.createdAt.getTime() / 1000),
  });

  return redirect(stepUp ? `/account?continue=${value}` : callback(params, value));
};

/** Only a verified assertion for this exact sign-in can turn a continuation into a code. */
export const finishStepUp = async (
  tx: Pick<WebContext["db"], "update">,
  sessionId: string,
  continuation: string,
  passkeyId: string
) => {
  const code = opaque();

  const [grant] = await tx
    .update(webGrant)
    .set({
      hash: digest(code),
      kind: "code",
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
      authTime: Math.floor(Date.now() / 1000),
      passkeyId,
    })
    .where(
      and(
        eq(webGrant.hash, digest(continuation)),
        eq(webGrant.kind, "assertion"),
        eq(webGrant.sessionId, sessionId),
        gt(webGrant.expiresAt, new Date())
      )
    )
    .returning();

  if (!grant) return error("InvalidGrant", 400);

  return Response.json({ redirect: callback(grant, code) });
};
