import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  uuid,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// Better Auth's tables. Property names are the field names its Drizzle adapter reads.

export const user = pgTable(
  "user",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    login: text("login").notNull(),
    githubId: text("github_id").notNull(),
    primaryEmail: text("primary_email").notNull(),
    commitEmail: text("commit_email"),
    hasBoundHost: boolean("has_bound_host").notNull().default(false),
  },
  (t) => [
    uniqueIndex("user_login_lower_idx").on(sql`lower(${t.login})`),
    uniqueIndex("user_github_id_idx").on(t.githubId),
  ]
);

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    clientKind: text("client_kind"),
    deviceName: text("device_name"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [index("session_user_id_idx").on(t.userId)]
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("account_user_id_idx").on(t.userId)]
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)]
);

export const jwks = pgTable("jwks", {
  id: text("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  alg: text("alg"),
  crv: text("crv"),
});

export const deviceCode = pgTable("device_code", {
  id: text("id").primaryKey(),
  deviceCode: text("device_code").notNull().unique(),
  userCode: text("user_code").notNull().unique(),
  userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  status: text("status").notNull(),
  lastPolledAt: timestamp("last_polled_at", { withTimezone: true }),
  pollingInterval: integer("polling_interval"),
  clientId: text("client_id"),
  scope: text("scope"),
});

// Polaris's own tables.

/** A device's sign-in in flight: started at `/sign-in`, finished by trading its code once. */
export const signIn = pgTable("sign_in", {
  id: text("id").primaryKey(),
  browserHash: text("browser_hash").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  state: text("state").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").unique(),
  codeExpiresAt: timestamp("code_expires_at", { withTimezone: true }),
});

export const invite = pgTable(
  "invite",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    inviteeId: text("invitee_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    inviteeGithubId: text("invitee_github_id").notNull(),
    shareId: text("share_id").notNull(),
    shareTitle: text("share_title").notNull(),
    shareKind: text("share_kind").notNull(),
    hostName: text("host_name").notNull(),
    hostRelayAddress: text("host_relay_address").notNull(),
    hostNoiseKey: text("host_noise_key").notNull(),
    hostRelayUrl: text("host_relay_url"),
    role: text("role").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(),
    capabilityHash: text("capability_hash").notNull().unique(),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
  },
  (t) => [index("invite_invitee_idx").on(t.inviteeId, t.status)]
);

export const shareDevice = pgTable(
  "share_device",
  {
    inviteId: text("invite_id")
      .notNull()
      .references(() => invite.id, { onDelete: "cascade" }),
    noiseKey: text("noise_key").notNull(),
    relayAddress: text("relay_address").notNull(),
    // The session that accepted on this device; signing it out takes the device off the Share.
    sessionId: text("session_id")
      .notNull()
      .references(() => session.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("share_device_key_idx").on(t.inviteId, t.noiseKey),
    index("share_device_session_idx").on(t.sessionId),
  ]
);

const at = (name: string) => timestamp(name, { withTimezone: true });

const owner = () =>
  text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" });

const signInId = () =>
  text("session_id")
    .notNull()
    .references(() => session.id, { onDelete: "cascade" });

export const webHost = pgTable(
  "web_host",
  {
    hostId: text("host_id").notNull(),
    userId: owner(),
    name: text("name").notNull(),
    relayUrl: text("relay_url").notNull(),
    relayAddress: text("relay_address").notNull(),
    noiseKey: text("noise_key").notNull(),
    protocolVersion: integer("protocol_version").notNull(),
    daemonVersion: text("daemon_version").notNull(),
    boundAt: at("bound_at")
      .notNull()
      .default(sql`clock_timestamp()`),
    registeredAt: at("registered_at").notNull().defaultNow(),
    lastSeenAt: at("last_seen_at"),
    capabilityHash: text("capability_hash").notNull().unique(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.hostId] })]
);

export const webPasskey = pgTable(
  "web_passkey",
  {
    id: text("id").primaryKey(),
    userId: owner(),
    name: text("name").notNull(),
    recovery: boolean("recovery").notNull().default(false),
    credentialId: text("credential_id").notNull().unique(),
    publicKey: text("public_key").notNull(),
    lastUsedAt: at("last_used_at"),
    counter: bigint("counter", { mode: "number" }).notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [index("web_passkey_user_idx").on(t.userId)]
);

// Keep starts until expiry even after sign-out or consumption: the limit belongs to the Account.
export const webRecovery = pgTable(
  "web_recovery",
  {
    challenge: text("challenge").primaryKey(),
    userId: owner(),
    sessionId: text("session_id").references(() => session.id, { onDelete: "set null" }),
    codeHash: text("code_hash").notNull(),
    issuedAt: at("issued_at")
      .notNull()
      .default(sql`clock_timestamp()`),
    expiresAt: at("expires_at").notNull(),
    approvedBy: text("approved_by"),
  },
  (t) => [
    uniqueIndex("web_recovery_code_idx").on(t.userId, t.codeHash),
    index("web_recovery_expiry_idx").on(t.expiresAt),
  ]
);

export const webBrowser = pgTable(
  "web_browser",
  {
    id: text("id").primaryKey(),
    userId: owner(),
    sessionId: signInId(),
    passkeyId: text("passkey_id"),
    noiseKey: text("noise_key").notNull(),
    relayAddress: text("relay_address").notNull(),
    deviceName: text("device_name").notNull(),
    authTime: integer("auth_time").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    lastStatementAt: at("last_statement_at").notNull().defaultNow(),
    revokedAt: at("revoked_at"),
  },
  (t) => [
    uniqueIndex("web_browser_key_idx").on(t.userId, t.noiseKey),
    index("web_browser_session_idx").on(t.sessionId),
  ]
);

export const webChallenge = pgTable(
  "web_challenge",
  {
    id: text("id").primaryKey(),
    sessionId: signInId(),
    purpose: text("purpose").notNull(),
    challenge: text("challenge").notNull(),
    passkeyId: text("passkey_id"),
    expiresAt: at("expires_at").notNull(),
    continuation: text("continuation"),
    target: text("target"),
  },
  (t) => [
    index("web_challenge_session_idx").on(t.sessionId),
    index("web_challenge_expiry_idx").on(t.expiresAt),
  ]
);

/** Grants are keyed by digest. Rotation changes the digest, not the family. */
export const webGrant = pgTable(
  "web_grant",
  {
    hash: text("hash").primaryKey(),
    kind: text("kind").notNull(),
    sessionId: signInId(),
    expiresAt: at("expires_at").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    state: text("state").notNull(),
    challenge: text("challenge").notNull(),
    scope: text("scope").notNull(),
    familyId: uuid("family_id").notNull().defaultRandom().unique(),
    replay: text("replay"),
    previousHash: text("previous_hash"),
    nonce: text("nonce"),
    passkeyId: text("passkey_id").references(() => webPasskey.id, { onDelete: "cascade" }),
    authTime: integer("auth_time").notNull(),
  },
  (t) => [
    index("web_grant_session_idx").on(t.sessionId),
    index("web_grant_expiry_idx").on(t.expiresAt),
  ]
);

/** Retain spent digests until the family ends; only the latest successor may be retried. */
export const webSpentRefresh = pgTable(
  "web_spent_refresh",
  {
    hash: text("hash").primaryKey(),
    familyId: uuid("family_id")
      .notNull()
      .references(() => webGrant.familyId, { onDelete: "cascade" }),
    retryUntil: at("retry_until").notNull(),
  },
  (t) => [index("web_spent_refresh_family_idx").on(t.familyId)]
);
