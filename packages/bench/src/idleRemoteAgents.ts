/**
 * The idle scenario with Remote Agents on (ENG-1186): a local relay and an Account Server
 * over loopback HTTP; the Daemon holds the route's relay connection and no gateway calls.
 */
import { PersonId } from "@polaris/protocol";
import { relayAddress, toBase64Url } from "@polaris/protocol/relay";
import { generateRelayIdentity, generateStaticKeyPair } from "@polaris/protocol/relay/party";
import { Effect } from "effect";
import { startRelay } from "../../../apps/daemon/src/linkedDevices/device.testing.ts";
import { startFakeIssuer } from "../../../apps/daemon/src/shares/issuer.testing.ts";
import { connect, type Daemon } from "./daemon.ts";

const GATEWAY = "https://mcp.example.test";

/** Starts the relay and the issuer for the run; they stop with the scope. */
export const remoteAgentServices = Effect.acquireRelease(
  Effect.promise(async () => ({
    relay: await startRelay(),
    issuer: await startFakeIssuer({ http: true }),
  })),
  ({ relay, issuer }) =>
    Effect.promise(async () => {
      issuer.stop();
      await relay.stop();
    })
);

type Services = Effect.Success<typeof remoteAgentServices>;

/** Points the relay route at the local relay and turns Remote Agents on, until connected. */
const turnOn = (daemon: Daemon, { relay, issuer }: Services) =>
  Effect.gen(function* () {
    const rpc = (yield* connect(daemon, "socket", "remote-agents")).connection.client;
    const identity = generateRelayIdentity();

    const gateway = {
      address: yield* Effect.promise(() => relayAddress(identity.publicKey)),
      noise: generateStaticKeyPair(),
    };

    yield* rpc["relayRoute.setUrl"]({ url: relay.url });

    yield* rpc["remoteAgents.enable"]({
      gatewayUrl: GATEWAY,
      resource: `${GATEWAY}/mcp`,
      account: {
        issuer: issuer.issuer,
        personId: PersonId.make("p1"),
        login: "bench",
        name: "Bench",
      },
      grant: ["read", "start", "turn"],
      link: { relayAddress: gateway.address, noiseKey: toBase64Url(gateway.noise.publicKey) },
      hostName: "bench",
      permissionMode: null,
    });

    for (let i = 0; i < 400; i++) {
      if ((yield* rpc["remoteAgents.status"]()).connected) return;
      yield* Effect.sleep("25 millis");
    }

    return yield* Effect.die(new Error("the Remote Agents route never connected"));
  });

/** The idle scenario's Remote Agents: `on` turns the route on once the Daemon is up. */
export const idleRemoteAgents = Effect.map(remoteAgentServices, (services) => ({
  on: (daemon: Daemon) => Effect.scoped(turnOn(daemon, services)),
  notes: ["Remote Agents on: the route's relay connection held to a local relay; no gateway calls"],
}));
