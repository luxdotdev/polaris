import { WEB_APP_HOST_REGISTRATION_LIFETIME_S, WebAppHostRegistration } from "@polaris/protocol";
import { and, eq, gt, lte } from "drizzle-orm";
import { Option, Schema } from "effect";
import { session, webChallenge, webPasskey } from "../db/schema.ts";
import { digest, error, opaque, type Transaction } from "./context.ts";

export const BindTarget = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));

const readTarget = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ bindHost: BindTarget }))
);

const readRegistration = Schema.decodeUnknownSync(Schema.fromJsonString(WebAppHostRegistration));

const idOf = (hash: string) => `bind:${hash}`;

// The first POST reserves this exact signed registration for the initiating Desktop App sign-in.
export const takeBindApproval = async (
  tx: Transaction,
  sessionId: string,
  registration: string
) => {
  const id = idOf(digest(registration));
  const now = new Date();
  await tx.delete(webChallenge).where(lte(webChallenge.expiresAt, now));

  const [approved] = await tx
    .delete(webChallenge)
    .where(
      and(
        eq(webChallenge.id, id),
        eq(webChallenge.sessionId, sessionId),
        eq(webChallenge.purpose, "approved:bind-host"),
        gt(webChallenge.expiresAt, now)
      )
    )
    .returning();

  if (approved?.passkeyId) {
    const [key] = await tx
      .select({ id: webPasskey.id })
      .from(webPasskey)
      .where(eq(webPasskey.id, approved.passkeyId));

    if (key) return true;
  }

  const expiresAt = new Date(
    Date.parse(readRegistration(registration).issuedAt) +
      WEB_APP_HOST_REGISTRATION_LIFETIME_S * 1000
  );

  await tx
    .insert(webChallenge)
    .values({
      id,
      sessionId,
      purpose: "pending:bind-host",
      challenge: registration,
      target: opaque(),
      expiresAt,
    })
    .onConflictDoNothing();

  return false;
};

export const pendingBind = async (tx: Transaction, userId: string, hash: string) => {
  const [pending] = await tx
    .select({
      registration: webChallenge.challenge,
      nonce: webChallenge.target,
      deviceName: session.deviceName,
      requestedAt: session.createdAt,
    })
    .from(webChallenge)
    .innerJoin(session, eq(session.id, webChallenge.sessionId))
    .where(
      and(
        eq(webChallenge.id, idOf(hash)),
        eq(webChallenge.purpose, "pending:bind-host"),
        gt(webChallenge.expiresAt, new Date()),
        eq(session.userId, userId),
        gt(session.expiresAt, new Date())
      )
    );

  return pending;
};

export const bindDetails = async (tx: Transaction, userId: string, body: string) => {
  const target = Option.getOrUndefined(readTarget(body));
  const pending = target && (await pendingBind(tx, userId, target.bindHost));

  if (!pending) return error("InvalidRegistration", 400);
  const { hostId, name, relayAddress, relayUrl } = readRegistration(pending.registration);

  return Response.json({
    hostId,
    name,
    relayAddress,
    relayUrl,
    deviceName: pending.deviceName,
    signedInAt: pending.requestedAt.toISOString(),
  });
};

// The nonce also changes if a consumed registration is posted again after the Host was removed.
export const approveBind = async (
  tx: Transaction,
  row: typeof webChallenge.$inferSelect,
  passkeyId: string
) => {
  if (!row.target || !row.continuation) return error("InvalidRegistration", 400);

  const [approved] = await tx
    .update(webChallenge)
    .set({ purpose: "approved:bind-host", passkeyId })
    .where(
      and(
        eq(webChallenge.id, idOf(row.target)),
        eq(webChallenge.purpose, "pending:bind-host"),
        eq(webChallenge.target, row.continuation),
        gt(webChallenge.expiresAt, new Date())
      )
    )
    .returning({ id: webChallenge.id });

  return approved ? Response.json({}) : error("InvalidRegistration", 400);
};
