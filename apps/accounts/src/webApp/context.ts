import { and, eq, gt } from "drizzle-orm";
import { Option, Schema } from "effect";
import type { Auth } from "../auth/index.ts";
import type { AccountsConfig, WebAppConfig } from "../config.ts";
import type { Database } from "../db/index.ts";
import type { PollTiming } from "../server/pollClock.ts";
import { session, user } from "../db/schema.ts";
import { ACCESS_TYPE, CLIENT_ID, verify } from "./tokens.ts";

export interface WebContext {
  readonly db: Database;
  readonly auth: Auth;
  readonly config: AccountsConfig & { webApp: WebAppConfig };
  readonly events: EventTarget;
  readonly changed: (userId: string) => void;
  readonly pollTiming: PollTiming;
}

export const error = (tag: string, status: number) => Response.json({ _tag: tag }, { status });

export const oauthError = (code: string, status = 400) =>
  Response.json(
    { error: code, error_description: code.replaceAll("_", " ") },
    { status, headers: status === 401 ? { "www-authenticate": "Basic" } : {} }
  );

export const redirect = (location: string) =>
  new Response(null, { status: 302, headers: { location, "cache-control": "no-store" } });

export const opaque = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

export const digest = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");

export const seconds = () => Math.floor(Date.now() / 1000);

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type Person = NonNullable<Awaited<ReturnType<typeof sessionOf>>>;

/** Serialize enrollment, removal and each person's two limits across server instances. */
export const lockPerson = async (tx: Transaction, userId: string) => {
  await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
};

/** A supplied credential is authoritative. Never fall back to cookies on a bad bearer token. */
export const sessionOf = async ({ config, auth }: WebContext, request: Request) => {
  const authorization = request.headers.get("authorization");
  const headers = new Headers();

  if (authorization !== null) {
    if (!/^Bearer \S+$/i.test(authorization)) return undefined;
    headers.set("authorization", authorization);
  } else {
    if (request.method !== "GET" && request.headers.get("origin") !== config.origin)
      return undefined;
    headers.set("cookie", request.headers.get("cookie") ?? "");
  }

  const current = await auth.api.getSession({
    headers,
    query: { disableCookieCache: true, disableRefresh: true },
  });

  if (!current) return undefined;

  return {
    userId: current.user.id,
    sessionId: current.session.id,
    createdAt: current.session.createdAt,
  };
};

const Access = Schema.Struct({
  azp: Schema.Literal(CLIENT_ID),
  sub: Schema.String,
  sid: Schema.String,
  scope: Schema.String,
  amr: Schema.Array(Schema.String),
  auth_time: Schema.Int,
  passkey_id: Schema.optionalKey(Schema.String),
});

export const webAccess = async ({ config, auth, db }: WebContext, request: Request) => {
  const token = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];

  if (!token) return undefined;

  const claims = Schema.decodeUnknownOption(Access)(
    await verify(auth, config.origin, token, ACCESS_TYPE)
  );

  if (Option.isNone(claims)) return undefined;
  const { sub, sid, scope, amr, auth_time, passkey_id } = claims.value;

  if (!scope.split(" ").includes("web-app")) return undefined;

  const [active] = await db
    .select({ id: session.id })
    .from(session)
    .where(and(eq(session.id, sid), eq(session.userId, sub), gt(session.expiresAt, new Date())));

  if (!active) return undefined;

  return {
    userId: sub,
    sessionId: sid,
    authTime: auth_time,
    passkeyId: amr.includes("passkey") ? (passkey_id ?? null) : null,
    scope,
  };
};
