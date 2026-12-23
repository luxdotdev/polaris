import { and, desc, eq, exists, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "../db/index.ts";
import {
  oauthAccessToken,
  oauthClient,
  oauthClientAssertion,
  oauthConsent,
  oauthRefreshToken,
} from "../db/oauth.ts";
import { session } from "../db/schema.ts";

/** One Remote Agent as `GET /v1/remote-agents` answers it. */
export interface RemoteAgentRow {
  readonly agentId: string;
  readonly clientId: string;
  readonly name: string;
  readonly uri: string | null;
  readonly logoUri: string | null;
  readonly resource: string | null;
  readonly scopes: ReadonlyArray<string>;
  readonly connectedAt: Date | null;
  readonly lastUsedAt: Date | null;
}

/** The person's Remote Agents (their consents, with each client's metadata), newest use first. */
export const listAgents = async (db: Database, userId: string): Promise<Array<RemoteAgentRow>> => {
  const rows = await db
    .select({
      agentId: oauthConsent.id,
      clientId: oauthConsent.clientId,
      name: oauthClient.name,
      uri: oauthClient.uri,
      logoUri: oauthClient.icon,
      resources: oauthConsent.resources,
      scopes: oauthConsent.scopes,
      connectedAt: oauthConsent.createdAt,
      lastUsedAt: oauthConsent.lastUsedAt,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .where(eq(oauthConsent.userId, userId))
    .orderBy(
      desc(sql`coalesce(${oauthConsent.lastUsedAt}, ${oauthConsent.createdAt})`),
      desc(oauthConsent.id)
    );

  return rows.map(({ resources, name, ...row }) => ({
    ...row,
    name: name ?? row.clientId,
    resource: resources?.[0] ?? null,
  }));
};

/** Removes the person's consent to each of `clientIds` and every token those clients hold for them. */
export const removeAgents = (
  db: Pick<Database, "transaction">,
  userId: string,
  clientIds: ReadonlyArray<string>
) =>
  clientIds.length === 0
    ? Promise.resolve()
    : db.transaction(async (tx) => {
        const theirs = (table: typeof oauthConsent | typeof oauthRefreshToken) =>
          and(eq(table.userId, userId), inArray(table.clientId, [...clientIds]));

        await tx.delete(oauthConsent).where(theirs(oauthConsent));
        // Access-token rows go with their refresh token (`refresh_id` cascades).
        await tx.delete(oauthRefreshToken).where(theirs(oauthRefreshToken));
        await tx
          .delete(oauthAccessToken)
          .where(
            and(
              eq(oauthAccessToken.userId, userId),
              inArray(oauthAccessToken.clientId, [...clientIds])
            )
          );
      });

/** `DELETE /v1/remote-agents/{agentId}`: false when it isn't one of the person's agents. */
export const revokeAgent = async (db: Database, userId: string, agentId: string) => {
  const [consent] = await db
    .select({ clientId: oauthConsent.clientId })
    .from(oauthConsent)
    .where(and(eq(oauthConsent.id, agentId), eq(oauthConsent.userId, userId)));

  if (consent === undefined) return false;
  await removeAgents(db, userId, [consent.clientId]);

  return true;
};

/** The clients that hold refresh tokens issued in one of `sessionIds`. */
const clientsOfSessions = async (
  db: Pick<Database, "selectDistinct">,
  userId: string,
  sessionIds: Array<string>
) => {
  if (sessionIds.length === 0) return [];

  const rows = await db
    .selectDistinct({ clientId: oauthRefreshToken.clientId })
    .from(oauthRefreshToken)
    .where(
      and(eq(oauthRefreshToken.userId, userId), inArray(oauthRefreshToken.sessionId, sessionIds))
    );

  return rows.map((row) => row.clientId);
};

/** Also used in the transaction that ends browser sign-ins during passkey recovery. */
export const removeSessionAgents = async (
  db: Pick<Database, "selectDistinct" | "transaction">,
  userId: string,
  sessionIds: string[]
) => removeAgents(db, userId, await clientsOfSessions(db, userId, sessionIds));

/** What a sign-out ends: one session, or all of the person's but one, or all of them. */
export type EndedSessions =
  | { readonly kind: "one"; readonly sessionId: string }
  | { readonly kind: "others"; readonly keep: string }
  | { readonly kind: "all" };

/** Removes the Remote Agents connected in the sessions a sign-out is about to end. */
export const removeAgentsOfSessions = async (
  db: Database,
  userId: string,
  ended: EndedSessions
) => {
  if (ended.kind === "all") {
    const rows = await db
      .selectDistinct({ clientId: oauthConsent.clientId })
      .from(oauthConsent)
      .where(eq(oauthConsent.userId, userId));

    return removeAgents(
      db,
      userId,
      rows.map((row) => row.clientId)
    );
  }

  const sessionIds =
    ended.kind === "one"
      ? [ended.sessionId]
      : (
          await db
            .select({ id: session.id })
            .from(session)
            .where(and(eq(session.userId, userId), ne(session.id, ended.keep)))
        ).map((row) => row.id);

  return removeSessionAgents(db, userId, sessionIds);
};

/** Records that a token was just issued to the person's consent for `clientId`. */
export const touchAgent = (db: Database, userId: string, clientId: string) =>
  db
    .update(oauthConsent)
    .set({ lastUsedAt: new Date() })
    .where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)));

/** The most expired rows one token request removes from each table, so none waits on a backlog. */
const EXPIRED_BATCH = 100;

/**
 * Removes OAuth rows that expired over an hour ago (a margin for clocks that differ). Until then
 * they stay: a spent refresh token or a seen assertion is how a replay is recognised, and once
 * expired both are refused by their date alone. The newest refresh token an agent got in a session
 * stays as long as that session does: `clientsOfSessions` finds the agent by it at sign-out.
 */
export const removeExpired = async (db: Database) => {
  const newer = alias(oauthRefreshToken, "newer");

  const superseded = db
    .select({ id: newer.id })
    .from(newer)
    .where(
      and(
        eq(newer.sessionId, oauthRefreshToken.sessionId),
        eq(newer.clientId, oauthRefreshToken.clientId),
        eq(newer.userId, oauthRefreshToken.userId),
        sql`(${newer.expiresAt}, ${newer.id}) > (${oauthRefreshToken.expiresAt}, ${oauthRefreshToken.id})`
      )
    );

  const unneeded = or(isNull(oauthRefreshToken.sessionId), exists(superseded));

  for (const [table, removable] of [
    [oauthRefreshToken, unneeded],
    [oauthClientAssertion, undefined],
  ] as const) {
    const batch = db
      .select({ id: table.id })
      .from(table)
      .where(and(lt(table.expiresAt, sql`now() - interval '1 hour'`), removable))
      .orderBy(table.expiresAt)
      .limit(EXPIRED_BATCH)
      .for("update", { skipLocked: true });

    await db.delete(table).where(inArray(table.id, batch));
  }
};
