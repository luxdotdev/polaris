import { sql } from "drizzle-orm";
import { primaryKey, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

/**
 * One Host link (README: The link): a person's Host at one issuer, what the gateway dials it
 * with, and the link's own keys. Private halves are sealed by the key vault; nothing a tool
 * carried, and no token, is ever stored.
 */
export const hostLink = pgTable(
  "host_link",
  {
    issuer: text("issuer").notNull(),
    personId: text("person_id").notNull(),
    hostId: text("host_id").notNull(),
    /** What Remote Agents pass as `host`; unique per person, case ignored. */
    name: text("name").notNull(),
    hostRelayAddress: text("host_relay_address").notNull(),
    /** The Host's Noise static public key, base64url. */
    hostNoiseKey: text("host_noise_key").notNull(),
    /** Null: the gateway's default relay. */
    relayUrl: text("relay_url"),
    linkRelayAddress: text("link_relay_address").notNull(),
    linkNoiseKey: text("link_noise_key").notNull(),
    /** The link's Ed25519 seed and X25519 secret, sealed together by the vault (base64url). */
    linkSecret: text("link_secret").notNull(),
    registeredAt: timestamp("registered_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.issuer, t.personId, t.hostId] }),
    uniqueIndex("host_link_name_idx").on(t.issuer, t.personId, sql`lower(${t.name})`),
  ]
);

export type HostLinkRow = typeof hostLink.$inferSelect;
