/**
 * One gateway: `/mcp` for Remote Agents, its RFC 9728 metadata, the Host registry and
 * `/healthz` (README is the contract).
 */
import { REMOTE_AGENT_SCOPE } from "@polaris/protocol";
import { Redacted } from "effect";
import { tokenVerifier, type TokenVerifier } from "./auth/tokens.ts";
import type { GatewayConfig } from "./config.ts";
import type { Database } from "./db/index.ts";
import type { KeyVault } from "./keys/vault.ts";
import { linkPool } from "./links/pool.ts";
import type { Log } from "./log.ts";
import { hostCalls } from "./mcp/hostCalls.ts";
import { mcpHttp, metadataPathFor } from "./mcp/http.ts";
import { rateLimiter } from "./mcp/rate.ts";
import { remoteTools } from "./mcp/tools.ts";
import { registryHttp } from "./registry/http.ts";
import { registryStore } from "./registry/store.ts";

export interface GatewayOptions {
  readonly config: GatewayConfig;
  readonly db: Database;
  readonly vault: KeyVault;
  readonly log: Log;
  /** For tests: keys other than the issuer's JWKS. */
  readonly verifier?: TokenVerifier;
  /** For tests: a shorter idle time before a link closes. */
  readonly linkIdleMs?: number | undefined;
  /** For tests: the wait before a refused relay upgrade is dialled again. */
  readonly backoff?: ((attempt: number) => number) | undefined;
}

export const gatewayServer = (options: GatewayOptions) => {
  const { config, log } = options;

  const verifier =
    options.verifier ?? tokenVerifier({ issuer: config.issuer, resource: config.resource });

  const store = registryStore(options.db, options.vault, config.issuer);

  const pool = linkPool({
    log,
    seen: (owner) => void store.seen(owner.personId, owner.hostId).catch(() => {}),
    idleMs: options.linkIdleMs,
    backoff: options.backoff,
    gatewayKey: config.relayKey === undefined ? undefined : Redacted.value(config.relayKey),
  });

  const calls = hostCalls({
    vault: options.vault,
    pool,
    issuer: config.issuer,
    defaultRelay: config.relayUrls[0] ?? "",
  });

  const mcp = mcpHttp({
    config,
    verifier,
    tools: remoteTools(store, calls),
    allow: rateLimiter(),
    log,
  });

  const registry = registryHttp({ config, verifier, store, log, forget: pool.forget });

  const metadata = {
    resource: config.resource,
    authorization_servers: [config.issuer],
    scopes_supported: [REMOTE_AGENT_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Polaris",
  };

  const metadataPaths = new Set([metadataPathFor(""), metadataPathFor("/mcp")]);

  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;

    if (path === "/healthz") return new Response("ok");

    if (metadataPaths.has(path)) return Response.json(metadata);

    if (path === "/mcp") return mcp(request);

    return (await registry(request)) ?? new Response("Not Found", { status: 404 });
  };

  return { fetch, pool, store, close: pool.closeAll };
};
