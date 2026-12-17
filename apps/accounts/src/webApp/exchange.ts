import { constantTimeEqual, symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { and, eq, gt } from "drizzle-orm";
import { Redacted } from "effect";
import { session, user, webGrant, webSpentRefresh } from "../db/schema.ts";
import { ACCESS_TOKEN_TTL_S, REFRESH_TOKEN_TTL_S } from "../remoteAgents/plugin.ts";
import { challengeOf } from "../signIn/index.ts";
import { uniqueParameters } from "./authorize.ts";
import { digest, oauthError, opaque, seconds, type WebContext, webAccess } from "./context.ts";
import { ACCESS_TYPE, CLIENT_ID, ID_TYPE, PASSKEY_ACR, sign } from "./tokens.ts";

type Grant = typeof webGrant.$inferSelect;

const GRACE_MS = 30_000;

const profile = (
  person: Pick<typeof user.$inferSelect, "login" | "name" | "image" | "id">,
  scope: string
) => {
  if (!scope.split(" ").includes("profile")) return { sub: person.id };

  return {
    sub: person.id,
    preferred_username: person.login,
    name: person.name,
    picture: person.image,
  };
};

export const userInfo = async (ctx: WebContext, req: Request) => {
  const access = await webAccess(ctx, req);

  if (!access) return oauthError("invalid_token", 401);
  const person = await ctx.db.query.user.findFirst({ where: eq(user.id, access.userId) });

  if (!person) return oauthError("invalid_token", 401);

  return Response.json(profile(person, access.scope));
};

const mint = async (ctx: WebContext, grant: Grant, refreshToken?: string) => {
  const [person] = await ctx.db
    .select({ id: user.id, login: user.login, name: user.name, image: user.image })
    .from(session)
    .innerJoin(user, eq(session.userId, user.id))
    .where(and(eq(session.id, grant.sessionId), gt(session.expiresAt, new Date())));

  if (!person) return oauthError("invalid_grant");
  const iat = seconds();

  const common = {
    sub: person.id,
    sid: grant.sessionId,
    iat,
    exp: iat + ACCESS_TOKEN_TTL_S,
    auth_time: grant.authTime,
    amr: grant.passkeyId ? ["passkey"] : ["github"],
  };

  const idToken = await sign(ctx.auth, ID_TYPE, {
    ...common,
    aud: CLIENT_ID,
    ...profile(person, grant.scope),
    acr: grant.passkeyId ? PASSKEY_ACR : "0",
    nonce: grant.nonce ?? undefined,
  });

  const accessToken = await sign(ctx.auth, ACCESS_TYPE, {
    ...common,
    aud: ctx.config.origin,
    azp: CLIENT_ID,
    scope: grant.scope,
    jti: opaque(),
    passkey_id: grant.passkeyId ?? undefined,
  });

  return Response.json({
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_S,
    scope: grant.scope,
    id_token: idToken,
    access_token: accessToken,
    refresh_token: refreshToken,
  });
};

const codeMatches = (grant: Grant, form: URLSearchParams) => {
  const verifier = form.get("code_verifier") ?? "";

  return (
    grant.redirectUri === form.get("redirect_uri") &&
    /^[A-Za-z0-9._~-]{43,128}$/.test(verifier) &&
    challengeOf(verifier) === grant.challenge
  );
};

type Transaction = Parameters<Parameters<WebContext["db"]["transaction"]>[0]>[0];

// Lock the same row for every generation. After waiting on a rotation the digest may be in the spent list.
const refreshGrant = async (tx: Transaction, hash: string) => {
  const [current] = await tx
    .select()
    .from(webGrant)
    .where(and(eq(webGrant.kind, "refresh"), eq(webGrant.hash, hash)))
    .for("update");

  if (current) return current;
  const [spent] = await tx.select().from(webSpentRefresh).where(eq(webSpentRefresh.hash, hash));

  if (!spent) return undefined;

  const [grant] = await tx
    .select()
    .from(webGrant)
    .where(eq(webGrant.familyId, spent.familyId))
    .for("update");

  if (!grant) return undefined;

  if (grant.previousHash === hash && spent.retryUntil > new Date()) return grant;
  await tx.delete(webGrant).where(eq(webGrant.familyId, spent.familyId));

  return undefined;
};

const rotate = async (tx: Transaction, grant: Grant, hash: string, key: string) => {
  if (grant.hash !== hash) {
    if (!grant.replay) return undefined;

    return { grant, refreshToken: await symmetricDecrypt({ key, data: grant.replay }) };
  }

  const refreshToken = opaque();
  const replay = await symmetricEncrypt({ key, data: refreshToken });
  await tx
    .insert(webSpentRefresh)
    .values({ hash, familyId: grant.familyId, retryUntil: new Date(Date.now() + GRACE_MS) });
  await tx
    .update(webGrant)
    .set({
      hash: digest(refreshToken),
      previousHash: hash,
      replay,
      expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_S * 1000),
    })
    .where(eq(webGrant.familyId, grant.familyId));

  return { grant, refreshToken };
};

const exchange = async (ctx: WebContext, form: URLSearchParams, code: boolean) => {
  const hash = digest(form.get(code ? "code" : "refresh_token") ?? "");

  const result = await ctx.db.transaction(async (tx) => {
    const grant = code
      ? (
          await tx
            .select()
            .from(webGrant)
            .where(and(eq(webGrant.hash, hash), eq(webGrant.kind, "code")))
            .for("update")
        )[0]
      : await refreshGrant(tx, hash);

    if (!grant || grant.expiresAt <= new Date()) return undefined;

    if (form.has("scope") && form.get("scope") !== grant.scope) return undefined;

    if (!code) return rotate(tx, grant, hash, Redacted.value(ctx.config.secret));
    const valid = codeMatches(grant, form);

    if (!valid || !grant.scope.split(" ").includes("offline_access")) {
      await tx.delete(webGrant).where(eq(webGrant.hash, hash));

      return valid ? { grant, refreshToken: undefined } : undefined;
    }

    const refreshToken = opaque();
    await tx
      .update(webGrant)
      .set({
        kind: "refresh",
        hash: digest(refreshToken),
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_S * 1000),
      })
      .where(eq(webGrant.hash, hash));

    return { grant, refreshToken };
  });

  return result ? mint(ctx, result.grant, result.refreshToken) : oauthError("invalid_grant");
};

export const isBasic = (request: Request) =>
  /^Basic /i.test(request.headers.get("authorization") ?? "");

const validClient = (ctx: WebContext, request: Request) => {
  const encoded = request.headers.get("authorization")?.slice(6) ?? "";
  const credentials = Buffer.from(encoded, "base64").toString();
  const separator = credentials.indexOf(":");

  if (!isBasic(request) || separator < 1) return false;

  // RFC 6749 §2.3.1 form-encodes each half before joining them with a colon.
  const decode = (part: string) => decodeURIComponent(part.replaceAll("+", " "));

  try {
    const client = decode(credentials.slice(0, separator));
    const secret = decode(credentials.slice(separator + 1));

    return (
      client === CLIENT_ID && constantTimeEqual(secret, Redacted.value(ctx.config.webApp.secret))
    );
  } catch {
    return false;
  }
};

export const tokenEndpoint = async (ctx: WebContext, req: Request, revoke: boolean) => {
  if (!validClient(ctx, req)) return oauthError("invalid_client", 401);

  if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded"))
    return oauthError("invalid_request");
  const form = new URLSearchParams(await req.text());

  if (
    !uniqueParameters(form) ||
    form.has("client_secret") ||
    (form.has("client_id") && form.get("client_id") !== CLIENT_ID)
  )
    return oauthError("invalid_request");

  if (form.has("resource") && form.get("resource") !== ctx.config.origin)
    return oauthError("invalid_target");

  if (revoke) {
    if (!form.get("token")) return oauthError("invalid_request");
    await ctx.db
      .delete(webGrant)
      .where(and(eq(webGrant.hash, digest(form.get("token") ?? "")), eq(webGrant.kind, "refresh")));

    return new Response(null, { status: 200 });
  }

  const grant = form.get("grant_type");

  if (grant !== "authorization_code" && grant !== "refresh_token")
    return oauthError("unsupported_grant_type");

  return exchange(ctx, form, grant === "authorization_code");
};
