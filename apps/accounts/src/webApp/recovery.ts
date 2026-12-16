import { randomBytes } from "node:crypto";
import {
  SignedWebAppRecoveryApproval,
  WEB_APP_RECOVERY_LIFETIME_S,
  WebAppRecoveryApproval,
  WebAppRecoveryChallenge,
  WebAppRecoveryCode,
  webAppRecoveryMessage,
} from "@polaris/protocol";
import { relayAddress, verifyEd25519 } from "@polaris/protocol/relay";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/server";
import { and, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, sql } from "drizzle-orm";
import { Option, Schema } from "effect";
import {
  session,
  webBrowser,
  webChallenge,
  webGrant,
  webHost,
  webPasskey,
  webRecovery,
} from "../db/schema.ts";
import { removeSessionAgents } from "../remoteAgents/store.ts";
import {
  digest,
  error,
  type Person,
  seconds,
  type Transaction,
  type WebContext,
} from "./context.ts";

const readCode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ code: WebAppRecoveryCode }))
);

const readStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ challenge: WebAppRecoveryChallenge.fields.challenge }))
);

const readEnvelope = Schema.decodeUnknownOption(
  Schema.fromJsonString(SignedWebAppRecoveryApproval)
);

const readApproval = Schema.decodeUnknownOption(Schema.fromJsonString(WebAppRecoveryApproval));

const invalid = () => error("InvalidRecovery", 400);

export const startRecovery = async (
  tx: Transaction,
  person: Person,
  options: PublicKeyCredentialCreationOptionsJSON
) => {
  const { userId, sessionId } = person;

  const [host] = await tx
    .select({ id: webHost.hostId })
    .from(webHost)
    .where(eq(webHost.userId, userId))
    .limit(1)
    .for("share");

  if (!host) return error("RecoveryUnavailable", 403);
  await tx.delete(webRecovery).where(lte(webRecovery.expiresAt, new Date()));

  const starts = await tx
    .select({ challenge: webRecovery.challenge })
    .from(webRecovery)
    .where(eq(webRecovery.userId, userId));

  if (starts.length >= 3) return error("RecoveryLimit", 429);
  const code = randomBytes(5).toString("hex").toUpperCase();
  const expiresAt = new Date((seconds() + WEB_APP_RECOVERY_LIFETIME_S) * 1000);
  await tx
    .insert(webRecovery)
    .values({ userId, sessionId, challenge: options.challenge, codeHash: digest(code), expiresAt });

  return Response.json({ code, expiresAt: expiresAt.toISOString(), options });
};

const forBrowser = (person: Person, challenge: string) =>
  and(
    eq(webRecovery.userId, person.userId),
    eq(webRecovery.sessionId, person.sessionId),
    eq(webRecovery.challenge, challenge),
    gt(webRecovery.expiresAt, new Date())
  );

export const recoveryStatus = async (ctx: WebContext, person: Person, body: string) => {
  const input = Option.getOrUndefined(readStatus(body));

  if (!input) return invalid();

  const [row] = await ctx.db
    .select({ approvedBy: webRecovery.approvedBy })
    .from(webRecovery)
    .where(forBrowser(person, input.challenge));

  return row ? Response.json({ approved: row.approvedBy !== null }) : invalid();
};

// Spend the approval before checking the credential. A failed ceremony needs a new code.
export const takeRecovery = async (ctx: WebContext, person: Person, challenge: string) => {
  const [row] = await ctx.db
    .update(webRecovery)
    .set({ sessionId: null })
    .where(and(forBrowser(person, challenge), isNotNull(webRecovery.approvedBy)))
    .returning();

  return row;
};

// Hold the original binding through commit. A refreshed listing is not a new binding.
export const stillBound = async (tx: Transaction, userId: string, challenge: string) => {
  const [host] = await tx
    .select({ id: webHost.hostId })
    .from(webRecovery)
    .innerJoin(webHost, eq(webHost.capabilityHash, webRecovery.approvedBy))
    .where(
      and(
        eq(webRecovery.challenge, challenge),
        eq(webRecovery.userId, userId),
        eq(webHost.userId, userId),
        lt(webHost.boundAt, webRecovery.issuedAt),
        gt(webRecovery.expiresAt, new Date())
      )
    )
    .for("share", { of: webHost });

  return !!host;
};

export const finishRecovery = async (tx: Transaction, userId: string, keep: string) => {
  const signIns = await tx
    .select({ id: session.id, kind: session.clientKind })
    .from(session)
    .where(eq(session.userId, userId));

  const all = signIns.map(({ id }) => id);

  const browsers = signIns
    .filter(({ kind }) => kind !== "desktop" && kind !== "mobile")
    .map(({ id }) => id);

  await tx.delete(webChallenge).where(inArray(webChallenge.sessionId, all));
  await tx.delete(webGrant).where(inArray(webGrant.sessionId, all));
  await tx
    .update(webBrowser)
    .set({ revokedAt: new Date() })
    .where(and(eq(webBrowser.userId, userId), isNull(webBrowser.revokedAt)));
  await tx.delete(webPasskey).where(and(eq(webPasskey.userId, userId), ne(webPasskey.id, keep)));
  await tx.update(webRecovery).set({ sessionId: null }).where(eq(webRecovery.userId, userId));
  await removeSessionAgents(tx, userId, browsers);
  await tx.delete(session).where(inArray(session.id, browsers));
};

const verifiedApproval = async (
  body: string,
  issuer: string,
  host: typeof webHost.$inferSelect
) => {
  const envelope = Option.getOrUndefined(readEnvelope(body));

  if (!envelope) return undefined;
  const data = Option.getOrUndefined(readApproval(envelope.approval));

  if (
    !data ||
    data.issuer !== issuer ||
    data.hostId !== host.hostId ||
    data.personId !== host.userId ||
    data.exp <= seconds() ||
    data.exp > seconds() + WEB_APP_RECOVERY_LIFETIME_S
  )
    return undefined;
  const key = Buffer.from(envelope.key, "base64url");
  const sig = Buffer.from(envelope.sig, "base64url");

  if (key.toString("base64url") !== envelope.key || sig.toString("base64url") !== envelope.sig)
    return undefined;

  if ((await relayAddress(key)) !== host.relayAddress) return undefined;

  return (await verifyEd25519(key, webAppRecoveryMessage(envelope.approval), sig))
    ? data
    : undefined;
};

// Both requests need the same live Host capability. The signature alone is never a bearer grant.
export const hostRecovery = async (
  ctx: WebContext,
  request: Request,
  hostId: string,
  hash: string,
  approve: boolean
) => {
  const body = await request.text();

  if (body.length > 8192) return invalid();

  return ctx.db.transaction(async (tx) => {
    const [host] = await tx
      .select()
      .from(webHost)
      .where(and(eq(webHost.hostId, hostId), eq(webHost.capabilityHash, hash)))
      .for("share");

    if (!host) return error("Unauthorized", 401);

    const pending = and(
      eq(webRecovery.userId, host.userId),
      isNull(webRecovery.approvedBy),
      gt(webRecovery.expiresAt, sql`clock_timestamp()`),
      inArray(
        webRecovery.sessionId,
        tx
          .select({ id: session.id })
          .from(session)
          .where(and(eq(session.userId, host.userId), gt(session.expiresAt, new Date())))
      ),
      sql`exists (select 1 from ${webHost} where ${webHost.capabilityHash} = ${hash} and ${webHost.boundAt} < ${webRecovery.issuedAt})`
    );

    if (!approve) {
      const input = Option.getOrUndefined(readCode(body));

      if (!input) return invalid();

      const [row] = await tx
        .select()
        .from(webRecovery)
        .where(and(pending, eq(webRecovery.codeHash, digest(input.code))));

      return row
        ? Response.json({ challenge: row.challenge, exp: row.expiresAt.getTime() / 1000 })
        : invalid();
    }

    const approval = await verifiedApproval(body, ctx.config.origin, host);

    if (!approval) return invalid();

    const [applied] = await tx
      .update(webRecovery)
      .set({ approvedBy: hash })
      .where(
        and(
          pending,
          eq(webRecovery.challenge, approval.challenge),
          eq(webRecovery.expiresAt, new Date(approval.exp * 1000))
        )
      )
      .returning({ challenge: webRecovery.challenge });

    return applied ? new Response(null, { status: 204 }) : invalid();
  });
};
