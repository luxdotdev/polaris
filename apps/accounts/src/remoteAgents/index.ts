import { Effect } from "effect";
import { InvalidResource, RemoteAgentNotFound } from "../api/definition.ts";
import { Accounts, store } from "../server/services.ts";
import { listAgents, revokeAgent } from "./store.ts";

/** `GET /v1/remote-agents`: the person's Remote Agents, newest use first. */
export const remoteAgents = Effect.fn("remoteAgents")(function* (personId: string) {
  const { db, config } = yield* Accounts;
  const rows = yield* store(() => listAgents(db, personId));

  return rows.map((row) => ({
    agentId: row.agentId,
    clientId: row.clientId,
    name: row.name,
    uri: row.uri,
    logoUri: row.logoUri,
    resource: row.resource ?? config.mcpResources[0] ?? config.telemetryMcpResource ?? "",
    scopes: row.scopes,
    connectedAt: (row.connectedAt ?? new Date(0)).toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  }));
});

/** `DELETE /v1/remote-agents/{agentId}`: the consent and every refresh token of that client. */
export const revokeRemoteAgent = Effect.fn("revokeRemoteAgent")(function* (
  personId: string,
  agentId: string
) {
  const { db } = yield* Accounts;

  if (!(yield* store(() => revokeAgent(db, personId, agentId))))
    return yield* new RemoteAgentNotFound({ agentId });
});

/** `POST /v1/remote-agents/registration`: a 5-minute token only a gateway's Host registry takes. */
export const registrationToken = Effect.fn("registrationToken")(function* (
  personId: string,
  resource: string
) {
  const { auth, config } = yield* Accounts;

  if (!config.mcpResources.includes(resource))
    return yield* new InvalidResource({
      resource,
      message: "This Account Server doesn't issue tokens for that gateway.",
    });

  const { token } = yield* store(() =>
    auth.api.signRegistrationToken({ body: { personId, resource } })
  );

  return { jwt: token };
});
