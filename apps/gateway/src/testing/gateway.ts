/**
 * A whole gateway on a local port for tests: a fresh Postgres database, a local key vault and
 * an in-memory log. The port is taken first, so an Account Server can name its resource.
 */
import { freshDatabase } from "@polaris/accounts/src/testing/postgres.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { RelayIdentity } from "@polaris/protocol/relay/party";
import { Redacted, Schema } from "effect";
import type { GatewayConfig } from "../config.ts";
import { migrateDatabase, openDatabase } from "../db/index.ts";
import { localVault } from "../keys/vault.ts";
import { memoryLog } from "../log.ts";
import { MAX_BODY_BYTES } from "../mcp/http.ts";
import { gatewayServer } from "../server.ts";
import type { FakeHost } from "./host.ts";

export interface GatewayStart {
  readonly issuer: string;
  readonly relayUrls: ReadonlyArray<string>;
  readonly linkIdleMs?: number | undefined;
  readonly backoff?: ((attempt: number) => number) | undefined;
  /** The gateway key its link sockets prove to the relay. */
  readonly relayKey?: RelayIdentity | undefined;
}

/** What `PUT /v1/hosts/{hostId}` takes; tests send bad values on purpose. */
export interface RegistryBody {
  readonly name: string;
  readonly relayAddress: string;
  readonly noiseKey: string;
  readonly relayUrl?: string | null;
  readonly rotate?: boolean;
}

const Registered = Schema.Struct({
  hostId: Schema.String,
  name: Schema.String,
  link: Schema.Struct({ relayAddress: Schema.String, noiseKey: Schema.String }),
});

/** Takes a port; `start` brings the gateway up behind it. */
export const reserveGateway = () => {
  let handle: (request: Request) => Promise<Response> = async () =>
    new Response(null, { status: 503 });

  const http = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 70,
    maxRequestBodySize: MAX_BODY_BYTES,
    fetch: (request) => handle(request),
  });

  const origin = `http://127.0.0.1:${http.port}`;
  const resource = `${origin}/mcp`;

  const start = async (options: GatewayStart) => {
    const database = await freshDatabase();
    const { db, close } = openDatabase(database.url);
    await migrateDatabase(db);
    const vault = await localVault(crypto.getRandomValues(new Uint8Array(32)));
    const { log, lines } = memoryLog();

    const config: GatewayConfig = {
      origin,
      resource,
      issuer: options.issuer,
      relayUrls: options.relayUrls,
      databaseUrl: Redacted.make(database.url),
      kmsKey: Redacted.make(""),
      relayKey: options.relayKey === undefined ? undefined : Redacted.make(options.relayKey),
      port: http.port ?? 0,
    };

    const gateway = gatewayServer({
      config,
      db,
      vault,
      log,
      linkIdleMs: options.linkIdleMs,
      backoff: options.backoff,
    });

    handle = gateway.fetch;

    const hostsCall = (method: string, path: string, token: string, body?: RegistryBody) => {
      const headers = new Headers({ authorization: `Bearer ${token}` });
      const init: RequestInit = { method, headers };

      if (body !== undefined) {
        headers.set("content-type", "application/json");
        init.body = JSON.stringify(body);
      }

      return fetch(`${origin}${path}`, init);
    };

    /** Registers `host` as the Desktop App does, then turns its route on with the answer. */
    const register = async (
      token: string,
      host: FakeHost,
      name: string,
      hostId = crypto.randomUUID()
    ) => {
      const response = await hostsCall("PUT", `/v1/hosts/${hostId}`, token, {
        name,
        relayAddress: host.address,
        noiseKey: host.noiseKey,
      });

      if (response.status !== 200)
        throw new Error(`register: ${response.status} ${await response.text()}`);
      const registered = await Schema.decodeUnknownPromise(Registered)(await response.json());
      host.allow(registered.link.relayAddress, registered.link.noiseKey);

      return registered;
    };

    /** An MCP SDK client connected with `token` as its bearer. */
    const client = async (token: string) => {
      const mcp = new Client({ name: "test-agent", version: "0.0.0" });
      await mcp.connect(
        new StreamableHTTPClientTransport(new URL(resource), {
          requestInit: { headers: { authorization: `Bearer ${token}` } },
        })
      );

      return mcp;
    };

    return {
      gateway,
      db,
      lines,
      register,
      hostsCall,
      client,
      stop: async () => {
        gateway.close();
        await close();
        await database.drop();
      },
    };
  };

  return { origin, resource, start, stop: () => http.stop(true) };
};

export type StartedGateway = Awaited<ReturnType<ReturnType<typeof reserveGateway>["start"]>>;
