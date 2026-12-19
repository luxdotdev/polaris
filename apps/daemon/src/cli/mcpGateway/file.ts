/**
 * The private file behind `polaris mcp-gateway <file>`: the MCP servers the session would
 * otherwise get one by one. The Daemon writes it (`harness/acp/bridgeFiles.ts`); the gateway reads it.
 */
import {
  arrayOf,
  isObject,
  type Json,
  type JsonObject,
  loopbackUrl,
  parseJson,
  stringOf,
} from "../mcpWire.ts";

/** One of the Daemon's loopback MCP servers; its URL path is the session's token. */
export interface HttpBackend {
  readonly name: string;
  readonly url: string;
}

/** A stdio MCP server the gateway starts itself (agent-browser's). */
export interface StdioBackend {
  readonly name: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
}

export type BackendSpec = HttpBackend | StdioBackend;

export const BROWSER_GATEWAY = "polaris_browser";

export interface GatewayFile {
  readonly name?: typeof BROWSER_GATEWAY;
  readonly backends: ReadonlyArray<BackendSpec>;
}

/** The server name the gateway is handed under, and its three tools. */
export const GATEWAY_NAME = "polaris";

export const GATEWAY_TOOLS = { search: "search", describe: "describe", call: "call" } as const;

/** A backend's name: a plain identifier, so `server.tool` splits at its first dot. */
const SERVER_NAME = /^[A-Za-z0-9_-]+$/;

const strings = (value: Json | undefined): ReadonlyArray<string> | null => {
  const items = arrayOf(value);
  const out = items?.map(stringOf) ?? null;

  return out !== null && out.every((item) => item !== null) ? out : null;
};

const stringRecord = (value: Json | undefined): Readonly<Record<string, string>> | null => {
  if (!isObject(value)) return null;
  const out: Record<string, string> = {};

  for (const [key, item] of Object.entries(value)) {
    const text = stringOf(item);

    if (text === null) return null;
    out[key] = text;
  }

  return out;
};

const decodeStdio = (name: string, value: JsonObject): StdioBackend | null => {
  const command = stringOf(value.command);
  const args = strings(value.args ?? []);
  const env = stringRecord(value.env ?? {});

  return command === null || args === null || env === null ? null : { name, command, args, env };
};

const decodeBackend = (value: Json): BackendSpec | null => {
  if (!isObject(value)) return null;
  const name = stringOf(value.name);

  if (name === null || !SERVER_NAME.test(name)) return null;
  const url = stringOf(value.url);

  if (url !== null) return loopbackUrl(url) === null ? null : { name, url };

  return decodeStdio(name, value);
};

/** The file's backends, or null when any is malformed or a URL isn't the Daemon's loopback. */
export const decodeGatewayFile = (text: string): GatewayFile | null => {
  const value = parseJson(text);
  const items = isObject(value) ? arrayOf(value.backends) : null;
  const backends = items?.map(decodeBackend) ?? null;

  if (backends === null || !backends.every((backend) => backend !== null)) return null;
  const names = new Set(backends.map((backend) => backend.name));

  if (names.size !== backends.length || !isObject(value)) return null;

  if (value.name === undefined) return { backends };

  return value.name === BROWSER_GATEWAY && names.size === 1 && names.has(BROWSER_GATEWAY)
    ? { name: BROWSER_GATEWAY, backends }
    : null;
};

export interface Target {
  readonly server: string;
  readonly tool: string;
}

/** `server.tool`, or the `mcp__server__tool` form other agents' prompts use; null otherwise. */
export const parseTarget = (name: string): Target | null => {
  const mcp = /^mcp__([A-Za-z0-9_-]+?)__(.+)$/.exec(name);
  const dot = name.indexOf(".");
  const server = mcp?.[1] ?? (dot > 0 ? name.slice(0, dot) : "");
  const tool = mcp?.[2] ?? (dot > 0 ? name.slice(dot + 1) : "");

  return server === "" || tool === "" || !SERVER_NAME.test(server) ? null : { server, tool };
};
