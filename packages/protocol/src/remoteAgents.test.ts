import { expect, test } from "bun:test";
import { Schema } from "effect";
import { DaemonRpcDefinitions } from "./rpc.ts";
import { DEVICE_RPCS } from "./deviceGrants.ts";
import { RPC_GRANTS } from "./grants.ts";
import { RPC_CAPABILITIES } from "./rpcCapabilities.ts";
import { USER_RPCS } from "./userAccess.ts";
import {
  GatewayRegistrationClaims,
  REMOTE_AGENT_ROUTE_ACCESS,
  REMOTE_CATALOG,
  RemoteAgentRouteRpcs,
  RemoteAgentRpcs,
  RemoteAgentTokenClaims,
  RemoteHostTool,
} from "./remoteAgents.ts";

test("the route's RPCs are served to Clients, and the gateway's group is not", () => {
  const served = new Set(DaemonRpcDefinitions.requests.keys());

  expect([...RemoteAgentRouteRpcs.requests.keys()].filter((tag) => !served.has(tag))).toEqual([]);
  expect([...RemoteAgentRpcs.requests.keys()].filter((tag) => served.has(tag))).toEqual([]);
});

test("each route RPC has the access the contract gives it in every table", () => {
  for (const [tag, row] of Object.entries(REMOTE_AGENT_ROUTE_ACCESS)) {
    // SAFETY: the keys of REMOTE_AGENT_ROUTE_ACCESS are route RPC tags, all in DaemonRpcs.
    const rpc = tag as keyof typeof REMOTE_AGENT_ROUTE_ACCESS;

    expect([RPC_GRANTS[rpc], USER_RPCS[rpc], DEVICE_RPCS[rpc], RPC_CAPABILITIES[rpc]]).toEqual([
      row.grant,
      row.user,
      row.device,
      "remote-agents",
    ]);
  }
});

test("the catalog describes the gateway's own tool and every tool a Host serves, and no other", () => {
  expect(Object.keys(REMOTE_CATALOG).toSorted()).toEqual(
    ["hosts", ...RemoteHostTool.literals].toSorted()
  );
});

test("a registration token's claims never decode as a Remote Agent's access token", () => {
  const registration = Schema.encodeSync(GatewayRegistrationClaims)(
    new GatewayRegistrationClaims({
      iss: "https://auth.example.test",
      aud: "https://mcp.example.test/mcp",
      sub: Schema.decodeSync(GatewayRegistrationClaims.fields.sub)("person-1"),
      scope: "hosts",
      exp: 1_800_000_000,
    })
  );

  expect(Schema.decodeUnknownOption(RemoteAgentTokenClaims)(registration)._tag).toBe("None");
});
