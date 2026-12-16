import { and, desc, eq, gt, ne } from "drizzle-orm";
import { session, user, webBrowser, webGrant } from "../db/schema.ts";
import { removeAgentsOfSessions, type EndedSessions } from "../remoteAgents/store.ts";
import { startSignIn } from "../server/pages.ts";
import { listBrowsers } from "./browsers.ts";
import { error, redirect, sessionOf, type WebContext } from "./context.ts";
import { listHosts } from "./hosts.ts";
import { listPasskeys } from "./passkeys.ts";

const kindOf = (agent: string | null) => {
  if (/polaris.*(?:iphone|android)|okhttp|cfnetwork/i.test(agent ?? "")) return "mobile";

  if (/electron|polaris/i.test(agent ?? "")) return "desktop";

  return "browser";
};

const signIns = async ({ db }: WebContext, userId: string, sessionId: string) => {
  const rows = await db
    .select({
      id: session.id,
      userAgent: session.userAgent,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    })
    .from(session)
    .where(and(eq(session.userId, userId), gt(session.expiresAt, new Date())))
    .orderBy(desc(session.updatedAt));

  const devices = await db
    .select({ sid: webBrowser.sessionId, name: webBrowser.deviceName })
    .from(webBrowser)
    .where(eq(webBrowser.userId, userId))
    .orderBy(desc(webBrowser.lastStatementAt));

  const steppedUp = await db
    .select({ sid: webGrant.sessionId, passkeyId: webGrant.passkeyId })
    .from(webGrant)
    .innerJoin(session, eq(webGrant.sessionId, session.id))
    .where(
      and(
        eq(session.userId, userId),
        eq(webGrant.kind, "refresh"),
        gt(webGrant.expiresAt, new Date())
      )
    );

  return rows.map(({ id, userAgent, ...times }) => {
    const device = devices.find((d) => d.sid === id);
    const grants = steppedUp.filter((g) => g.sid === id);

    return {
      id,
      ...times,
      current: id === sessionId,
      kind: device || grants.length ? "web-app" : kindOf(userAgent),
      deviceName: device?.name ?? null,
      method: device || grants.some((g) => g.passkeyId !== null) ? "passkey" : "github",
    };
  });
};

export const endSignIns = async (
  ctx: WebContext,
  userId: string,
  ended: Exclude<EndedSessions, { kind: "all" }>
) => {
  const target =
    ended.kind === "one" ? eq(session.id, ended.sessionId) : ne(session.id, ended.keep);

  await removeAgentsOfSessions(ctx.db, userId, ended);

  const rows = await ctx.db
    .delete(session)
    .where(and(eq(session.userId, userId), target))
    .returning({ id: session.id });

  ctx.changed(userId);

  if (!rows.length && ended.kind === "one") return error("SignInNotFound", 404);

  return new Response(null, { status: 204 });
};

const summary = async (ctx: WebContext, userId: string, sessionId: string) => {
  const { db } = ctx;

  const [person] = await db
    .select({ personId: user.id, login: user.login, name: user.name, avatarUrl: user.image })
    .from(user)
    .where(eq(user.id, userId));

  if (!person) return error("Unauthorized", 401);

  const [passkeys, hosts, browsers, active] = await Promise.all([
    listPasskeys(db, userId, true),
    listHosts(db, userId),
    listBrowsers(db, userId, sessionId),
    signIns(ctx, userId, sessionId),
  ]);

  return Response.json({ ...person, passkeys, hosts, browsers, signIns: active });
};

export const account = async (ctx: WebContext, req: Request, path: string) => {
  if (req.headers.has("authorization")) return error("Unauthorized", 401);

  if (path === "/account/sign-in" && req.method === "GET")
    return startSignIn(ctx.auth, req, "/account/passkey/new");

  if (path === "/account/create" || path === "/account/app.js") return undefined;
  const who = await sessionOf(ctx, req);

  if (!who)
    return path.startsWith("/account") ? redirect("/account/create") : error("Unauthorized", 401);

  if (path === "/v1/account" && req.method === "GET")
    return summary(ctx, who.userId, who.sessionId);

  if (path === "/v1/account/sign-ins/sign-out-others" && req.method === "POST")
    return endSignIns(ctx, who.userId, { kind: "others", keep: who.sessionId });
  const id = /^\/v1\/account\/sign-ins\/([^/]+)$/.exec(path)?.[1];

  if (id && req.method === "DELETE")
    return endSignIns(ctx, who.userId, { kind: "one", sessionId: id });

  return undefined;
};
