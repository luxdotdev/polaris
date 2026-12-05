/**
 * Remote Agents' route on this Host (ADR 0124): `root/remote-agents.json` (0600), the config the
 * Desktop App turned it on with (null while off) and each admitted agent's first and last use.
 * No file means off. It holds public keys and identifiers only, no token.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RemoteAgentIdentity, RemoteAgentRouteConfig, Timestamp } from "@polaris/protocol";
import { Option, Schema } from "effect";

export const AgentUse = Schema.Struct({
  agent: RemoteAgentIdentity,
  firstUsedAt: Timestamp,
  lastUsedAt: Timestamp,
});

export type AgentUse = typeof AgentUse.Type;

export const RemoteAgentsSetting = Schema.Struct({
  config: Schema.NullOr(RemoteAgentRouteConfig),
  /** Newest use first; emptied when the route is turned off. */
  agents: Schema.Array(AgentUse),
});

export type RemoteAgentsSetting = typeof RemoteAgentsSetting.Type;

export const OFF: RemoteAgentsSetting = { config: null, agents: [] };

const codec = Schema.fromJsonString(RemoteAgentsSetting);

const decode = Schema.decodeUnknownOption(codec);

const encode = Schema.encodeSync(codec);

export const remoteAgentsPath = (root: string) => join(root, "remote-agents.json");

/** The stored setting; off when the file is missing or unreadable. */
export const readRemoteAgents = (root: string): RemoteAgentsSetting => {
  const path = remoteAgentsPath(root);

  if (!existsSync(path)) return OFF;

  return Option.getOrElse(decode(readFileSync(path, "utf8")), () => OFF);
};

export const writeRemoteAgents = (root: string, setting: RemoteAgentsSetting): void => {
  const path = remoteAgentsPath(root);
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${encode(setting)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
};
