import {
  WEB_APP_BROWSER_IDLE_EXPIRY_MS,
  WEB_APP_MAX_BROWSERS,
  WEB_APP_PASSKEY_AMR,
  WEB_APP_STATEMENT_LIFETIME_S,
  WEB_APP_STATEMENT_TYP,
  WebAppBrowser,
  webAppPasskeyStale,
} from "@polaris/protocol";
import { and, desc, eq, gt, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { Option, Schema } from "effect";
import type { Database } from "../db/index.ts";
import { session, webBrowser, webPasskey } from "../db/schema.ts";
import { error, lockPerson, sessionOf, webAccess, type WebContext } from "./context.ts";
import { sign } from "./tokens.ts";

const REGISTRATION_MAX_AGE_S = 5 * 60;

const registration = Schema.decodeUnknownOption(Schema.fromJsonString(WebAppBrowser));

const key = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ noiseKey: WebAppBrowser.fields.noiseKey }))
);

const noStore = { headers: { "cache-control": "no-store" } };

const missing = () => error("BrowserNotFound", 404);

type Browser = typeof webBrowser.$inferSelect;

type Grant = NonNullable<Awaited<ReturnType<typeof webAccess>>>;

const usable = (userId: string, now: Date) =>
  and(
    eq(webBrowser.userId, userId),
    isNull(webBrowser.revokedAt),
    gt(webBrowser.lastStatementAt, new Date(now.getTime() - WEB_APP_BROWSER_IDLE_EXPIRY_MS))
  );

// Stable order for the Host's ETag, including when one of the browsers renews a statement.
const activeRows = (db: Pick<Database, "select">, userId: string, now = new Date()) =>
  db
    .select({ browser: webBrowser })
    .from(webBrowser)
    .innerJoin(session, eq(session.id, webBrowser.sessionId))
    .where(and(usable(userId, now), eq(session.userId, userId), gt(session.expiresAt, now)))
    .orderBy(desc(webBrowser.createdAt), webBrowser.id);

/** The relay peers in a bound Host's long-poll response. */
export const liveBrowsers = async (db: Database, userId: string) =>
  (await activeRows(db, userId)).map(({ browser: { noiseKey, relayAddress, deviceName } }) => ({
    noiseKey,
    relayAddress,
    deviceName,
  }));

/** Account Settings marks the browsers registered under this sign-in. */
export const listBrowsers = async (db: Database, userId: string, sessionId: string) =>
  (await activeRows(db, userId)).map(({ browser }) => ({
    browserId: browser.id,
    deviceName: browser.deviceName,
    createdAt: browser.createdAt.toISOString(),
    lastStatementAt: browser.lastStatementAt.toISOString(),
    current: browser.sessionId === sessionId,
  }));

const statement = async (ctx: WebContext, browser: Browser) => {
  // Anchor the lifetime to the committed issuance, not a later signing-key lookup.
  const iat = Math.floor(browser.lastStatementAt.getTime() / 1000);
  const exp = iat + WEB_APP_STATEMENT_LIFETIME_S;

  const jwt = await sign(ctx.auth, WEB_APP_STATEMENT_TYP, {
    iss: ctx.config.origin,
    aud: ctx.config.origin,
    sub: browser.userId,
    iat,
    exp,
    auth_time: browser.authTime,
    amr: [WEB_APP_PASSKEY_AMR],
    cnf: { noiseKey: browser.noiseKey, relayAddress: browser.relayAddress },
    deviceName: browser.deviceName,
  });

  return { jwt, expiresAt: new Date(exp * 1000).toISOString() };
};

const register = async (ctx: WebContext, grant: Grant, body: WebAppBrowser) => {
  const { userId, sessionId, passkeyId, authTime } = grant;

  if (passkeyId === null) return error("PasskeyRequired", 403);

  const result = await ctx.db.transaction(async (tx) => {
    await lockPerson(tx, userId);
    const now = new Date();
    const age = Math.floor(now.getTime() / 1000) - authTime;

    if (age < 0 || age > REGISTRATION_MAX_AGE_S) return error("PasskeyRequired", 403);

    const [credential] = await tx
      .select({ id: webPasskey.id })
      .from(webPasskey)
      .where(and(eq(webPasskey.userId, userId), eq(webPasskey.id, passkeyId)));

    if (!credential) return error("PasskeyRequired", 403);

    const [active] = await tx
      .select({ id: session.id })
      .from(session)
      .where(and(eq(session.id, sessionId), eq(session.userId, userId), gt(session.expiresAt, now)))
      .for("share");

    if (!active) return error("Unauthorized", 401);

    const rows = await activeRows(tx, userId, now);
    const existing = rows.find(({ browser }) => browser.noiseKey === body.noiseKey);

    if (!existing && rows.length >= WEB_APP_MAX_BROWSERS) return error("BrowserLimit", 409);

    const fields = {
      passkeyId,
      deviceName: body.deviceName,
      relayAddress: body.relayAddress,
      authTime,
      lastStatementAt: now,
    };

    const [browser] = await tx
      .insert(webBrowser)
      .values({
        id: crypto.randomUUID(),
        userId,
        sessionId,
        noiseKey: body.noiseKey,
        createdAt: now,
        ...fields,
      })
      .onConflictDoUpdate({
        target: [webBrowser.userId, webBrowser.noiseKey],
        set: fields,
        // Only a ceremony after idle expiry can restore that key. Revocation is final.
        setWhere:
          and(
            eq(webBrowser.sessionId, sessionId),
            isNull(webBrowser.revokedAt),
            or(
              gt(
                webBrowser.lastStatementAt,
                new Date(now.getTime() - WEB_APP_BROWSER_IDLE_EXPIRY_MS)
              ),
              lt(
                webBrowser.lastStatementAt,
                new Date(authTime * 1000 - WEB_APP_BROWSER_IDLE_EXPIRY_MS)
              )
            )
          ) ?? sql`false`,
      })
      .returning();

    return browser ?? missing();
  });

  if (result instanceof Response) return result;
  ctx.changed(userId);

  return Response.json({ browserId: result.id, statement: await statement(ctx, result) }, noStore);
};

const renew = async (ctx: WebContext, grant: Grant, noiseKey: string) => {
  const { userId, sessionId } = grant;

  const result = await ctx.db.transaction(async (tx) => {
    await lockPerson(tx, userId);
    const now = new Date();

    const [row] = await tx
      .select({ browser: webBrowser })
      .from(webBrowser)
      .innerJoin(session, eq(session.id, webBrowser.sessionId))
      .where(
        and(
          usable(userId, now),
          eq(webBrowser.sessionId, sessionId),
          eq(webBrowser.noiseKey, noiseKey),
          gt(session.expiresAt, now)
        )
      )
      .for("update", { of: webBrowser });

    if (!row) return missing();

    if (webAppPasskeyStale({ auth_time: row.browser.authTime }, Math.floor(now.getTime() / 1000))) {
      return error("PasskeyRequired", 403);
    }

    await tx
      .update(webBrowser)
      .set({ lastStatementAt: now })
      .where(eq(webBrowser.id, row.browser.id));

    return { ...row.browser, lastStatementAt: now };
  });

  if (result instanceof Response) return result;

  return Response.json(await statement(ctx, result), noStore);
};

const revoke = async (ctx: WebContext, userId: string, target: SQL) => {
  const now = new Date();

  const [row] = await ctx.db
    .update(webBrowser)
    .set({ revokedAt: now })
    .where(and(usable(userId, now), target))
    .returning({ id: webBrowser.id });

  if (!row) return missing();
  ctx.changed(userId);

  return new Response(null, { status: 204 });
};

const settings = async (ctx: WebContext, request: Request, removeId?: string) => {
  const who = await sessionOf(ctx, request);

  if (!who) return error("Unauthorized", 401);

  if (removeId !== undefined) return revoke(ctx, who.userId, eq(webBrowser.id, removeId));

  return Response.json(await listBrowsers(ctx.db, who.userId, who.sessionId), noStore);
};

const browserPath = "/v1/web-app/browsers";

/** Registration, renewal and sign-out use the Web App token. Account Settings uses a session. */
export async function browsers(ctx: WebContext, request: Request): Promise<Response | undefined> {
  const { pathname } = new URL(request.url);
  const { method } = request;

  if (method === "GET" && pathname === browserPath) return settings(ctx, request);

  const removeId =
    method === "DELETE" ? /^\/v1\/web-app\/browsers\/([^/]+)$/.exec(pathname)?.[1] : undefined;

  if (removeId && removeId !== "current") return settings(ctx, request, removeId);

  const registering = method === "POST" && pathname === browserPath;
  const renewing = method === "POST" && pathname === "/v1/web-app/statements";

  if (!registering && !renewing && removeId !== "current") return undefined;
  const grant = await webAccess(ctx, request);

  if (!grant) return error("Unauthorized", 401);
  const text = await request.text();

  if (registering) {
    const body = registration(text);

    if (Option.isNone(body) || body.value.deviceName.includes("\0"))
      return error("InvalidRegistration", 400);

    return register(ctx, grant, body.value);
  }

  const body = key(text);

  if (Option.isNone(body)) return error("InvalidRegistration", 400);
  const { noiseKey } = body.value;

  if (renewing) return renew(ctx, grant, noiseKey);

  return revoke(
    ctx,
    grant.userId,
    sql`${webBrowser.sessionId} = ${grant.sessionId} and ${webBrowser.noiseKey} = ${noiseKey}`
  );
}
