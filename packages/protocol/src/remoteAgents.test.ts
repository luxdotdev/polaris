import { expect, test } from "bun:test";
import { Schema } from "effect";
import { DaemonRpcDefinitions } from "./rpc.ts";
import {
  GatewayRegistrationClaims,
  REMOTE_CATALOG,
  RemoteAgentRouteRpcs,
  RemoteAgentRpcs,
  RemoteAgentTokenClaims,
  RemoteHostTool,
} from "./remoteAgents.ts";

test("the route's and the gateway's RPC tags are free in DaemonRpcs, so the groups can be merged or served beside it", () => {
  const taken = new Set(DaemonRpcDefinitions.requests.keys());

  const added = [...RemoteAgentRouteRpcs.requests.keys(), ...RemoteAgentRpcs.requests.keys()];

  expect(added.filter((tag) => taken.has(tag))).toEqual([]);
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
