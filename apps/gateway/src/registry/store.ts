/**
 * The Host registry (README: The Host registry API): one row per Host link of a person at
 * the gateway's issuer. Holds the Host's public parts and the link's sealed keys, nothing else.
 */
import { GATEWAY_MAX_HOSTS } from "@polaris/protocol";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { Schema } from "effect";
import type { Database } from "../db/index.ts";
import { type HostLinkRow, hostLink } from "../db/schema.ts";
import type { KeyVault } from "../keys/vault.ts";
import { newLink } from "./keys.ts";

export interface HostRegistration {
  readonly name: string;
  readonly relayAddress: string;
  readonly noiseKey: string;
  /** Null: the gateway's default relay. */
  readonly relayUrl: string | null;
  readonly rotate: boolean;
}

export type PutOutcome =
  | {
      readonly ok: true;
      readonly row: HostLinkRow;
      readonly change: "registered" | "updated" | "rotated";
    }
  | { readonly ok: false; readonly reason: "name-taken" | "limit" };

/** Postgres's unique_violation, as Bun's SQL reports it; Drizzle wraps it in `cause`. */
const UniqueViolation = Schema.Struct({ errno: Schema.Literal("23505") });

const Wrapped = Schema.Struct({ cause: UniqueViolation });

const isUniqueViolation = Schema.is(Schema.Union([UniqueViolation, Wrapped]));

/** The columns a rotation replaces: new link keys, never seen. */
const rotated = (link: Awaited<ReturnType<typeof newLink>>) => ({
  linkRelayAddress: link.relayAddress,
  linkNoiseKey: link.noiseKey,
  linkSecret: link.secret,
  lastSeenAt: null,
});

export const registryStore = (db: Database, vault: KeyVault, issuer: string) => {
  const mine = (personId: string) =>
    and(eq(hostLink.issuer, issuer), eq(hostLink.personId, personId));

  const one = (personId: string, hostId: string) =>
    and(mine(personId), eq(hostLink.hostId, hostId));

  const find = async (personId: string, hostId: string) =>
    (await db.select().from(hostLink).where(one(personId, hostId)).limit(1))[0] ?? null;

  /** The person's Hosts, by name. */
  const list = (personId: string): Promise<Array<HostLinkRow>> =>
    db
      .select()
      .from(hostLink)
      .where(mine(personId))
      .orderBy(asc(sql`lower(${hostLink.name})`));

  const nameTaken = async (personId: string, hostId: string, name: string) =>
    (
      await db
        .select({ hostId: hostLink.hostId })
        .from(hostLink)
        .where(
          and(
            mine(personId),
            ne(hostLink.hostId, hostId),
            eq(sql`lower(${hostLink.name})`, name.toLowerCase())
          )
        )
        .limit(1)
    ).length > 0;

  const insert = async (personId: string, hostId: string, input: HostRegistration) => {
    const link = await newLink(vault, { issuer, personId, hostId });

    // The person's lock makes the count and the insert one step: parallel PUTs can't pass the limit.
    return db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${issuer}), hashtext(${personId}))`
      );

      const count = (
        await tx.select({ hostId: hostLink.hostId }).from(hostLink).where(mine(personId))
      ).length;

      if (count >= GATEWAY_MAX_HOSTS) return { ok: false, reason: "limit" } as const;

      const [row] = await tx
        .insert(hostLink)
        .values({
          issuer,
          personId,
          hostId,
          name: input.name,
          hostRelayAddress: input.relayAddress,
          hostNoiseKey: input.noiseKey,
          relayUrl: input.relayUrl,
          linkRelayAddress: link.relayAddress,
          linkNoiseKey: link.noiseKey,
          linkSecret: link.secret,
          registeredAt: new Date(),
        })
        .returning();

      return { ok: true, row: row!, change: "registered" } as const;
    });
  };

  const update = async (personId: string, hostId: string, input: HostRegistration) => {
    const link = input.rotate ? await newLink(vault, { issuer, personId, hostId }) : null;

    const fields = {
      name: input.name,
      hostRelayAddress: input.relayAddress,
      hostNoiseKey: input.noiseKey,
      relayUrl: input.relayUrl,
    };

    const [row] = await db
      .update(hostLink)
      .set(link === null ? fields : { ...fields, ...rotated(link) })
      .where(one(personId, hostId))
      .returning();

    return { ok: true, row: row!, change: link === null ? "updated" : "rotated" } as const;
  };

  /** Registers or updates a Host; the same link is answered unless `rotate`. */
  const put = async (
    personId: string,
    hostId: string,
    input: HostRegistration
  ): Promise<PutOutcome> => {
    if (await nameTaken(personId, hostId, input.name)) return { ok: false, reason: "name-taken" };

    try {
      return (await find(personId, hostId)) === null
        ? await insert(personId, hostId, input)
        : await update(personId, hostId, input);
    } catch (error) {
      // Two registrations raced to one name, or one Host twice: the index decides.
      if (isUniqueViolation(error)) return { ok: false, reason: "name-taken" };
      throw error;
    }
  };

  /** Forgets the link and its keys; true when there was one. */
  const remove = async (personId: string, hostId: string) =>
    (await db.delete(hostLink).where(one(personId, hostId)).returning()).length > 0;

  /** A link to the Host completed a handshake now. */
  const seen = async (personId: string, hostId: string) => {
    await db.update(hostLink).set({ lastSeenAt: new Date() }).where(one(personId, hostId));
  };

  return { list, find, put, remove, seen };
};

export type RegistryStore = ReturnType<typeof registryStore>;
