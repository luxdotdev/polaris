import { Config, Effect, Redacted, Schema } from "effect";

/** What an Account Server needs to run; read from the environment by {@link readConfig}. */
export interface AccountsConfig {
  /** The public origin (`BETTER_AUTH_URL`): the statements' `iss`; Polaris Cloud's is https://auth.polaris.lux.dev. */
  readonly origin: string;
  readonly databaseUrl: Redacted.Redacted;
  readonly secret: Redacted.Redacted;
  readonly github: GitHubConfig;
  readonly port: number;
  /** Origins allowed to start a sign-in and receive its redirect (the Desktop App's loopback, say). */
  readonly trustedOrigins: ReadonlyArray<string>;
  /**
   * The gateway resources (RFC 8707) Remote Agents' tokens may be issued for (`MCP_RESOURCES`);
   * empty turns MCP OAuth and the Remote Agents API off.
   */
  readonly mcpResources: ReadonlyArray<string>;
  /** The site's Telemetry MCP (`TELEMETRY_MCP_RESOURCE`, ADR 0171): never a gateway, so never in `mcpResources`. */
  readonly telemetryMcpResource?: string | undefined;
  readonly webApp?: WebAppConfig | undefined;
  readonly telemetryRedirect?: string | undefined;
  readonly telemetryLoopback?: boolean;
}

export interface GitHubConfig {
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted;
  /** GitHub's web origin, where OAuth runs; GitHub Enterprise Server's in a self-hosted setup. */
  readonly webUrl: string;
  /** GitHub's REST API origin. */
  readonly apiUrl: string;
}

const trimSlash = (url: string) => url.replace(/\/+$/, "");

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** A gateway resource as `mcp()` takes it: HTTPS (HTTP on loopback), no credentials, query or fragment. */
export const isGatewayResource = (raw: string) => {
  if (!URL.canParse(raw) || raw.includes("#") || raw.includes("?")) return false;
  const url = new URL(raw);

  if (url.username !== "" || url.password !== "") return false;

  return url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
};

const listOf = (raw: string) =>
  raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

/** `MCP_RESOURCES` names something `mcp()` can't bind tokens to. */
export class InvalidMcpResource extends Schema.TaggedError<InvalidMcpResource>()(
  "InvalidMcpResource",
  { resource: Schema.String, message: Schema.String }
) {}

/** Whether this server issues OAuth tokens to MCP clients at all. */
export const issuesMcpTokens = (
  config: Pick<AccountsConfig, "mcpResources" | "telemetryMcpResource">
) => config.mcpResources.length > 0 || config.telemetryMcpResource !== undefined;

const mcpResources = Effect.gen(function* () {
  const resources = listOf(yield* Config.String("MCP_RESOURCES").pipe(Config.withDefault("")));
  const bad = resources.find((resource) => !isGatewayResource(resource));

  if (bad !== undefined)
    return yield* new InvalidMcpResource({
      resource: bad,
      message: `MCP_RESOURCES: ${bad} must be an https:// URL with no query or fragment.`,
    });

  return resources;
});

const telemetryMcpResource = Effect.fn("telemetryMcpResource")(function* (
  gateways: ReadonlyArray<string>
) {
  const raw = yield* Config.String("TELEMETRY_MCP_RESOURCE").pipe(Config.withDefault(""));
  const resource = raw.trim();

  if (resource === "") return undefined;

  if (!isGatewayResource(resource) || gateways.includes(resource))
    return yield* new InvalidMcpResource({
      resource,
      message: `TELEMETRY_MCP_RESOURCE: ${resource} must be an https:// URL with no query or fragment, and not one of MCP_RESOURCES.`,
    });

  return resource;
});

export interface WebAppConfig {
  readonly origins: readonly string[];
  readonly secret: Redacted.Redacted;
}

const WebOrigins = Schema.String.check(
  Schema.makeFilter(
    (raw) =>
      listOf(raw).every((origin) => isGatewayResource(origin) && new URL(origin).origin === origin),
    { expected: "comma-separated Web App origins (HTTPS or loopback)" }
  )
);

const webApp = Effect.gen(function* () {
  const origins = listOf(
    yield* Config.schema(WebOrigins, "WEB_APP_ORIGINS").pipe(Config.withDefault(""))
  );

  if (origins.length === 0) return undefined;
  const secret = yield* Config.schema(Schema.NonEmptyString, "WEB_APP_CLIENT_SECRET");

  return { origins, secret: Redacted.make(secret) };
});

const TelemetryRedirect = Schema.String.check(
  Schema.makeFilter(
    (raw) => raw === "" || raw === "https://polaris.lux.dev/telemetry/sign-in/callback",
    { expected: "the Polaris site telemetry HTTPS callback, or empty" }
  )
);

export const readConfig = Effect.gen(function* () {
  const origin = yield* Config.String("BETTER_AUTH_URL");
  const gateways = yield* mcpResources;

  return {
    origin: new URL(origin).origin,
    databaseUrl: yield* Config.Redacted("DATABASE_URL"),
    secret: yield* Config.Redacted("BETTER_AUTH_SECRET"),
    github: {
      clientId: yield* Config.String("GITHUB_CLIENT_ID"),
      clientSecret: yield* Config.Redacted("GITHUB_CLIENT_SECRET"),
      webUrl: trimSlash(
        yield* Config.String("GITHUB_URL").pipe(Config.withDefault("https://github.com"))
      ),
      apiUrl: trimSlash(
        yield* Config.String("GITHUB_API_URL").pipe(Config.withDefault("https://api.github.com"))
      ),
    },
    port: yield* Config.Port("PORT").pipe(Config.withDefault(3000)),
    trustedOrigins: listOf(yield* Config.String("TRUSTED_ORIGINS").pipe(Config.withDefault(""))),
    mcpResources: gateways,
    telemetryMcpResource: yield* telemetryMcpResource(gateways),
    webApp: yield* webApp,
    telemetryRedirect: yield* Config.schema(TelemetryRedirect, "TELEMETRY_ADMIN_REDIRECT_URI").pipe(
      Config.withDefault("")
    ),
    telemetryLoopback:
      (yield* Config.String("NODE_ENV").pipe(Config.withDefault("production"))) === "development",
  } satisfies AccountsConfig;
});
