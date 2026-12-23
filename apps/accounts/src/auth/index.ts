import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer } from "better-auth/plugins/bearer";
import { deviceAuthorization } from "better-auth/plugins/device-authorization";
import { type JwtOptions, jwt } from "better-auth/plugins/jwt";
import { Redacted } from "effect";
import type { AccountsConfig } from "../config.ts";
import { type Database, schema } from "../db/index.ts";
import { mcpPlugins, remoteAgentAccounts } from "../remoteAgents/plugin.ts";
import { type MetadataFetch, metadataTransport } from "../remoteAgents/transport.ts";
import { pendingGitHubSignIn } from "../signIn/github.ts";
import { webSigning } from "../webApp/tokens.ts";
import { githubHost, githubProvider } from "./github.ts";

/** Where Better Auth's routes live; the JWKS is `{origin}${AUTH_BASE_PATH}/jwks`. */
export const AUTH_BASE_PATH = "/api/auth";

/** How long a statement lives (ADR 0112). */
export const STATEMENT_TTL = "15m";

const DAY = 60 * 60 * 24;

/** Statements and Remote Agents' tokens are signed with the same Ed25519 JWKS. */
const jwtOptions = (config: AccountsConfig): JwtOptions => ({
  disableSettingJwtHeader: true,
  jwks: {
    keyPairConfig: { alg: "EdDSA", crv: "Ed25519" },
    rotationInterval: 30 * DAY,
    gracePeriod: 7 * DAY,
  },
  jwt: { issuer: config.origin, audience: config.origin, expirationTime: STATEMENT_TTL },
});

export interface AuthOptions {
  /** How client metadata documents are fetched; tests stand in for the internet here. */
  readonly fetchClientMetadata?: MetadataFetch;
  readonly sessionEnded?: (userId: string) => void;
}

export const authFor = (config: AccountsConfig, db: Database, options: AuthOptions = {}) =>
  betterAuth({
    appName: "Polaris",
    baseURL: config.origin,
    basePath: AUTH_BASE_PATH,
    secret: Redacted.value(config.secret),
    trustedOrigins: [...config.trustedOrigins],
    database: drizzleAdapter(db, { provider: "pg", schema }),
    databaseHooks: {
      session: {
        delete: {
          after: async (ended) => {
            options.sessionEnded?.(ended.userId);
          },
        },
      },
    },
    telemetry: { enabled: false },
    // Its own error page is Better Auth's, and can be framed.
    onAPIError: { errorURL: `${config.origin}/sign-in/failed` },
    session: {
      additionalFields: {
        clientKind: { type: "string", required: false, input: false },
        deviceName: { type: "string", required: false, input: false },
      },
    },
    user: {
      additionalFields: {
        login: { type: "string", required: true },
        githubId: { type: "string", required: true },
        primaryEmail: { type: "string", required: true },
        commitEmail: { type: "string", required: false, input: false },
      },
    },
    // A person is their GitHub account: never join two GitHub accounts into one person by address.
    account: { accountLinking: { enabled: false } },
    socialProviders: { github: githubProvider(config.github) },
    // A person's name, login and addresses come from GitHub only; the session JWT isn't a statement.
    // `/list-sessions` answers with every session's token (V-162); `GET /v1/account` lists them without.
    disabledPaths: ["/update-user", "/change-email", "/token", "/list-sessions"],
    plugins: [
      githubHost(config.github, db),
      pendingGitHubSignIn(db),
      bearer(),
      jwt(jwtOptions(config)),
      webSigning(jwtOptions(config)),
      deviceAuthorization({ verificationUri: "/device", expiresIn: "15m", interval: "5s" }),
      remoteAgentAccounts(db, jwtOptions(config)),
      ...mcpPlugins(config, db, options.fetchClientMetadata ?? metadataTransport()),
    ],
  });

export type Auth = ReturnType<typeof authFor>;
