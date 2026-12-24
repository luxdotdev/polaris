import { afterAll, expect, test } from "bun:test";
import {
  HostId,
  HostInfo,
  PersonId,
  RemoteAgentAccount,
  type RemoteAgentRouteConfig,
} from "@polaris/protocol";
import { relayAddress } from "@polaris/protocol/relay";
import { Effect, Layer } from "effect";
import { GatewayPeer, RelayRoute } from "../linkedDevices/route.ts";
import { newTempDir, removeTempDirSettled } from "../platform/tempDir.testing.ts";
import { pushRoute } from "../push/push.testing.ts";
import { RemoteAgentRoute } from "./route.ts";
import { readRemoteAgents, writeRemoteAgents } from "./settings.ts";

const roots: string[] = [];

afterAll(() => Promise.all(roots.map((root) => removeTempDirSettled(root))));

const KEY = Buffer.alloc(32, 7).toString("base64url");

const ADDRESS = await relayAddress(Buffer.alloc(32, 7));

const config: RemoteAgentRouteConfig = {
  gatewayUrl: "https://gateway.example",
  resource: "https://gateway.example/mcp",
  account: new RemoteAgentAccount({
    issuer: "https://accounts.example",
    personId: PersonId.make("person-1"),
    login: "rowan",
    name: "Rowan",
  }),
  grant: ["read", "start", "turn"],
  link: { relayAddress: ADDRESS, noiseKey: KEY },
  hostName: "studio",
  permissionMode: null,
};

/** The real route over a stored config, off the relay. */
const run = async <A, E>(use: (route: RemoteAgentRoute["Service"]) => Effect.Effect<A, E>) => {
  const root = newTempDir("remote-agents-route-");
  roots.push(root);
  writeRemoteAgents(root, { config, agents: [] });

  const relay = RelayRoute.of({
    ...pushRoute({ wake: () => "sent" }),
    linkInfo: Effect.succeed({
      address: ADDRESS,
      noiseKey: KEY,
      url: "wss://relay.example/v1",
      connected: true,
    }),
  });

  const layer = RemoteAgentRoute.layer({
    root,
    hostInfo: new HostInfo({
      hostId: HostId.make("host-1"),
      hostname: "studio",
      platform: "darwin",
      daemonVersion: "0.0.0",
      homeDir: "/home/rowan",
      startedAt: "2026-01-01T00:00:00.000Z",
    }),
  }).pipe(Layer.provide(Layer.merge(Layer.succeed(RelayRoute)(relay), GatewayPeer.layer)));

  const value = await Effect.runPromise(
    Effect.flatMap(RemoteAgentRoute, use).pipe(Effect.provide(layer))
  );

  return { value, stored: readRemoteAgents(root).config };
};

const shown = { grant: config.grant, permissionMode: config.permissionMode };

test("of two Grant changes made from the same Grant, only the first is written (V-341)", async () => {
  const { value, stored } = await run((route) =>
    Effect.all(
      [
        route.setGrant(["read"], "plan", shown),
        route.setGrant(["read", "turn"], "full-access", shown),
      ],
      { concurrency: "unbounded" }
    )
  );

  expect(stored).toMatchObject({ grant: ["read"], permissionMode: "plan" });
  // The second is told what the Host holds, so its app can show it.
  expect(value[1].config).toMatchObject({ grant: ["read"], permissionMode: "plan" });
});

test("a Grant is a set: the same one in another order is the one expected", async () => {
  const { stored } = await run((route) =>
    route.setGrant(["read"], null, { grant: ["turn", "read", "start"], permissionMode: null })
  );

  expect(stored?.grant).toEqual(["read"]);
});

test("an older Client, which sends no expected Grant, still sets it", async () => {
  const { stored } = await run((route) =>
    Effect.andThen(route.setGrant(["read"], "plan"), route.setGrant(["read", "start"], null))
  );

  expect(stored).toMatchObject({ grant: ["read", "start"], permissionMode: null });
});
