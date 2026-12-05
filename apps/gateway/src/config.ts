import { GATEWAY_MCP_PATH } from "@polaris/protocol";
import { secureRelayUrl } from "@polaris/protocol/relay";
import type { RelayIdentity } from "@polaris/protocol/relay/party";
import { Config, Effect, Option, Redacted, Schema } from "effect";
import { parseGatewayKey } from "./links/gatewayKey.ts";

/** What a gateway needs to run (README: Running it); read from the environment by {@link readConfig}. */
export interface GatewayConfig {
  /** The public origin, e.g. https://mcp.polaris.lux.dev. */
  readonly origin: string;
  /** `{origin}/mcp`: every token's `aud`, and what Hosts pin. */
  readonly resource: string;
  /** The one Account Server whose tokens it accepts, as tokens carry it in `iss`. */
  readonly issuer: string;
  /** The relays it may dial; the first is the default for a Host that names none. */
  readonly relayUrls: ReadonlyArray<string>;
  readonly databaseUrl: Redacted.Redacted;
  /** A KMS key reference, or 32 random bytes as base64 for a self-hosted gateway. */
  readonly kmsKey: Redacted.Redacted;
  /** The gateway key its link sockets prove to the relay; without one each is an ordinary client. */
  readonly relayKey?: Redacted.Redacted<RelayIdentity> | undefined;
  readonly port: number;
}

export class InvalidGatewayConfig extends Schema.TaggedError<InvalidGatewayConfig>()(
  "InvalidGatewayConfig",
  { message: Schema.String }
) {}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** An origin tokens can be bound to: https, or http on this machine (development and tests). */
const isOrigin = (raw: string) => {
  if (!URL.canParse(raw)) return false;
  const url = new URL(raw);

  return url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
};

const listOf = (raw: string) =>
  raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

const origin = (name: string) =>
  Effect.gen(function* () {
    const raw = yield* Config.String(name);

    if (!isOrigin(raw))
      return yield* new InvalidGatewayConfig({
        message: `${name}: ${raw} must be an https:// origin.`,
      });

    return new URL(raw).origin;
  });

const relayUrls = Effect.gen(function* () {
  const urls = listOf(yield* Config.String("POLARIS_GATEWAY_RELAY_URLS"));
  const bad = urls.find((url) => !secureRelayUrl(url));

  if (urls.length === 0 || bad !== undefined)
    return yield* new InvalidGatewayConfig({
      message: `POLARIS_GATEWAY_RELAY_URLS: give one or more wss:// relay URLs, comma-separated${bad === undefined ? "" : ` (${bad} is not one)`}.`,
    });

  return urls;
});

const relayKey = Effect.gen(function* () {
  const raw = yield* Config.option(Config.Redacted("POLARIS_GATEWAY_RELAY_KEY"));

  if (Option.isNone(raw) || Redacted.value(raw.value).trim() === "") return undefined;
  const key = parseGatewayKey(Redacted.value(raw.value));

  if (Option.isNone(key))
    return yield* new InvalidGatewayConfig({
      message: "POLARIS_GATEWAY_RELAY_KEY: give ed25519:<base64url 32-byte seed>.",
    });

  return Redacted.make(key.value);
});

export const readConfig = Effect.gen(function* () {
  const gateway = yield* origin("POLARIS_GATEWAY_URL");

  return {
    origin: gateway,
    resource: `${gateway}${GATEWAY_MCP_PATH}`,
    issuer: yield* origin("POLARIS_GATEWAY_ISSUER"),
    relayUrls: yield* relayUrls,
    databaseUrl: yield* Config.Redacted("DATABASE_URL"),
    kmsKey: yield* Config.Redacted("POLARIS_GATEWAY_KMS_KEY"),
    relayKey: yield* relayKey,
    port: yield* Config.Port("PORT").pipe(Config.withDefault(8080)),
  } satisfies GatewayConfig;
});
