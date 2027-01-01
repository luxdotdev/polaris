import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { type JwtOptions, signJWT } from "better-auth/plugins/jwt";
import { TELEMETRY_SCOPE } from "@polaris/protocol";
import { Option, Schema } from "effect";
import type { AccountsConfig } from "../config.ts";
import type { Database } from "../db/index.ts";
import { type EndedSessions, removeAgentsOfSessions, removeExpired, touchAgent } from "./store.ts";
import type { MetadataFetch } from "./transport.ts";

/** The scope a Remote Agent's access token holds (`@polaris/protocol`'s `REMOTE_AGENT_SCOPE`). */
export const REMOTE_AGENT_SCOPE = "agent";

/** ADR 0124: revoking a Remote Agent cuts it off within one access token's lifetime. */
export const ACCESS_TOKEN_TTL_S = 15 * 60;

export const REFRESH_TOKEN_TTL_S = 30 * 24 * 60 * 60;

export const REGISTRATION_TTL_S = 5 * 60;

export const REGISTRATION_TYP = "polaris-registration+jwt";

export const REGISTRATION_SCOPE = "hosts";

export const OAUTH_SIGN_IN_PATH = "/oauth/sign-in";

export const OAUTH_CONSENT_PATH = "/oauth/consent";

const OFFLINE_SCOPE = "offline_access";

const RegistrationRequest = Schema.Struct({ personId: Schema.String, resource: Schema.String });

/** An authorization that names what it is for; an empty or missing `resource` doesn't decode. */
const NamesResource = Schema.Struct({
  resource: Schema.Union([Schema.NonEmptyString, Schema.NonEmptyArray(Schema.NonEmptyString)]),
});

const namesResource = Schema.is(NamesResource);

/** `/revoke-session`'s body: the token of the session to end. */
const RevokeSessionBody = Schema.Struct({ token: Schema.String });

const revokedToken = (body: Option.Option<typeof RevokeSessionBody.Type>) =>
  Option.getOrUndefined(Option.map(body, (b) => b.token));

/** What each sign-out path ends; agents connected in those sessions go with them. */
const endedBy = async (
  path: string,
  revoked: string | undefined,
  current: { readonly sessionId: string; readonly userId: string },
  db: Database
): Promise<EndedSessions | undefined> => {
  switch (path) {
    case "/sign-out":
      return { kind: "one", sessionId: current.sessionId };
    case "/revoke-sessions":
      return { kind: "all" };
    case "/revoke-other-sessions":
      return { kind: "others", keep: current.sessionId };
    case "/revoke-session": {
      if (revoked === undefined) return undefined;

      const ended = await db.query.session.findFirst({
        columns: { id: true },
        where: (s, { and, eq }) => and(eq(s.token, revoked), eq(s.userId, current.userId)),
      });

      return ended === undefined ? undefined : { kind: "one", sessionId: ended.id };
    }

    default:
      return undefined;
  }
};

const SIGN_OUT_PATHS = new Set([
  "/sign-out",
  "/revoke-session",
  "/revoke-sessions",
  "/revoke-other-sessions",
]);

/**
 * Polaris's part of Remote Agents: the registration token, removing the agents connected in a
 * session when the person signs it out (expiry alone leaves them, as a refresh outlives it), and
 * removing expired OAuth rows.
 */
export const remoteAgentAccounts = (db: Database, jwtOptions: JwtOptions) =>
  ({
    id: "polaris-remote-agents",
    endpoints: {
      signRegistrationToken: createAuthEndpoint.serverOnly(
        { method: "POST", body: Schema.toStandardSchemaV1(RegistrationRequest) },
        async (ctx) => {
          const iat = Math.floor(Date.now() / 1000);

          const token = await signJWT(ctx, {
            options: jwtOptions,
            header: { typ: REGISTRATION_TYP },
            payload: {
              sub: ctx.body.personId,
              aud: ctx.body.resource,
              scope: REGISTRATION_SCOPE,
              iat,
              exp: iat + REGISTRATION_TTL_S,
            },
          });

          return ctx.json({ token });
        }
      ),
    },
    hooks: {
      before: [
        {
          // A code bound to no resource could be redeemed for one the person never saw.
          matcher: (ctx) => ctx.path === "/oauth2/authorize",
          handler: createAuthMiddleware(async (ctx) => {
            // The provider re-enters here after sign-in or consent, its parameters then in the query.
            const posted = ctx.method === "POST" && !("authorizeSettings" in ctx);

            if (!namesResource(posted ? ctx.body : ctx.query))
              throw new APIError("BAD_REQUEST", {
                error: "invalid_target",
                error_description: "resource is required: name the MCP endpoint to connect to",
              });
          }),
        },
        {
          matcher: (ctx) => SIGN_OUT_PATHS.has(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            const current = await getSessionFromCtx(ctx);

            if (current === null) return;
            const who = { sessionId: current.session.id, userId: current.user.id };
            const revoked = revokedToken(Schema.decodeUnknownOption(RevokeSessionBody)(ctx.body));
            const ended = await endedBy(ctx.path, revoked, who, db);

            if (ended !== undefined) await removeAgentsOfSessions(db, who.userId, ended);
          }),
        },
      ],
      // Only this endpoint adds refresh tokens and most assertions, so the tables need no timer.
      after: [
        {
          matcher: (ctx) => ctx.path === "/oauth2/token",
          handler: createAuthMiddleware(async (ctx) => {
            await removeExpired(db).catch((error) => {
              ctx.context.logger.error("Removing expired OAuth rows failed", error);
            });
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin;

/** Each resource tokens may be issued for, and the only scopes a token for it can hold. */
const mcpResourcesOf = (config: AccountsConfig) => [
  ...config.mcpResources.map((identifier) => ({
    identifier,
    allowedScopes: [REMOTE_AGENT_SCOPE, OFFLINE_SCOPE],
  })),
  ...(config.telemetryMcpResource === undefined
    ? []
    : [
        {
          identifier: config.telemetryMcpResource,
          allowedScopes: [TELEMETRY_SCOPE, OFFLINE_SCOPE],
        },
      ]),
];

/**
 * MCP OAuth for Remote Agents (README, MCP OAuth): `mcp()` bound to the configured gateway
 * resources, CIMD-only clients through `cimd()`, and the `client_name` claim. None when off.
 */
export const mcpPlugins = (config: AccountsConfig, db: Database, fetchMetadata: MetadataFetch) => {
  const resources = mcpResourcesOf(config);
  const [first] = resources;

  if (first === undefined) return [];

  return [
    mcp({
      loginPage: OAUTH_SIGN_IN_PATH,
      consentPage: OAUTH_CONSENT_PATH,
      resource: first.identifier,
      resources,
      // Rows seeded before a resource had scope limits get them too.
      resourceSeedMode: "merge",
      clientRegistrationDefaultResources: resources.map(({ identifier }) => identifier),
      scopes: [...new Set(resources.flatMap(({ allowedScopes }) => allowedScopes))],
      grantTypes: ["authorization_code", "refresh_token"],
      accessTokenExpiresIn: ACCESS_TOKEN_TTL_S,
      refreshTokenExpiresIn: REFRESH_TOKEN_TTL_S,
      extensions: [
        {
          claims: {
            accessToken: async ({ user, client }) => {
              if (user != null) await touchAgent(db, user.id, client.clientId);

              return client.name === undefined ? {} : { client_name: client.name };
            },
          },
        },
      ],
    }),
    cimd({ fetchClientMetadataResource: fetchMetadata, metadataProfile: "mcp-2026-07-28" }),
  ];
};
