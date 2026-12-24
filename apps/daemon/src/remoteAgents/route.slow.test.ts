/**
 * Remote Agents' route through a real relay process (ADR 0124): a Desktop App turns it on, a
 * fake Polaris Gateway proves the link's key from the link's address and calls
 * `RemoteAgentRpcs` with tokens from a fake Account Server; the Host admits only the pinned
 * person and issuer, and turning the route off cuts the gateway at once.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { connectRpcWith, socketTransport } from "@polaris/client";
import {
  Command,
  CommandId,
  DaemonRpcs,
  HarnessAvailability,
  HostHarnesses,
  Model,
  ModelId,
  PersonId,
  type RemoteAgentRouteStatus,
  RemoteAgentRpcs,
} from "@polaris/protocol";
import { fromBase64Url, toBase64Url } from "@polaris/protocol/relay";
import { Effect, Layer, Option, Redacted, Scope, Stream } from "effect";
import { Engine } from "../engine/Engine.ts";
import {
  completesTurns,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
} from "../engine/testing.ts";
import { Availability, type AvailabilityRefresh } from "../harness/availability/Availability.ts";
import { HarnessModelLists } from "../harness/HarnessRpcs.ts";
import {
  DeviceSocket,
  handshake,
  makeDevice,
  sessionTransport,
  startRelay,
  type TestDevice,
} from "../linkedDevices/device.testing.ts";
import { newTempDir, removeTempDirSettled } from "../platform/tempDir.testing.ts";
import { HostSecrets } from "../secrets/index.ts";
import { type FakeIssuer, type JwtClaims, startFakeIssuer } from "../shares/issuer.testing.ts";
import { startServer } from "../transport/server.ts";
import { TEST_USER_KEY } from "../transport/userAccess.testing.ts";
import { HarnessRegistry } from "../services.ts";
import { RemoteAgentServing } from "./serve.ts";

const GATEWAY = "https://mcp.example.test";

const RESOURCE = `${GATEWAY}/mcp`;

const CLIENT = "https://claude.test/oauth/client.json";

let relay: Awaited<ReturnType<typeof startRelay>>;

let issuer: FakeIssuer;

beforeAll(async () => {
  relay = await startRelay();
  issuer = await startFakeIssuer();
});

afterAll(async () => {
  issuer.stop();
  await relay.stop();
});

const seconds = () => Math.floor(Date.now() / 1000);

const token = (changes: JwtClaims = {}) =>
  Effect.promise(() =>
    issuer.jwt(
      {
        iss: issuer.issuer,
        aud: RESOURCE,
        sub: "p1",
        azp: CLIENT,
        client_name: "Claude",
        scope: "agent",
        iat: seconds(),
        exp: seconds() + 900,
        ...changes,
      },
      { typ: "at+jwt" }
    )
  ).pipe(Effect.map(Redacted.make));

const codex = new HarnessAvailability({
  harness: "codex",
  status: "ready",
  version: "1.0.0",
  minVersion: "1.0.0",
  olderThanTested: null,
  signInKind: null,
  detail: null,
  signInArgv: null,
});

/** How each reader asked this Host what is ready. */
const asked: Array<AvailabilityRefresh> = [];

const harnesses = new HostHarnesses({ harnesses: [codex], checkedAt: new Date().toISOString() });

const model = Model.make({
  id: ModelId.make("gpt-fixture"),
  name: "Fixture",
  description: null,
  efforts: [],
  defaultEffort: null,
  isDefault: true,
});

/** The Engine with a fake Harness and one Workspace, behind the gateway's server. */
const handlersIn = (root: string) => {
  const fake = makeFakeDriver("codex", { onTurn: completesTurns() });
  const driver = { ...fake.driver, listModels: Effect.succeed([model]) };

  const engine = engineLayer({
    filename: join(root, "events.sqlite"),
    fakes: makeFakes(),
    drivers: [{ ...fake, driver }],
  });

  const workspace = Layer.effectDiscard(
    Effect.flatMap(Engine, (e) =>
      e.dispatch({
        commandId: CommandId.make("register"),
        deviceLabel: "test",
        command: Command.cases.RegisterWorkspace.make({ path: fakeRepo(root), name: "Polaris" }),
      })
    )
  );

  const availability = Layer.succeed(Availability)({
    get: (refresh) =>
      Effect.sync(() => {
        asked.push(refresh);

        return harnesses;
      }),
    changes: Stream.make(harnesses),
  });

  return Layer.merge(RemoteAgentServing, workspace).pipe(
    Layer.provide(HarnessModelLists.layer),
    Layer.provide(
      Layer.succeed(HarnessRegistry)({
        get: () => Effect.succeed(driver),
        all: Effect.succeed([driver]),
      })
    ),
    Layer.provide(Layer.merge(engine, availability))
  );
};

const hello = { clientName: "test", clientVersion: "0", deviceLabel: "Desktop", capabilities: [] };

const daemon = (scope: Scope.Scope) =>
  Effect.gen(function* () {
    const root = newTempDir("pl-ra-", { short: true });
    yield* Scope.addFinalizer(
      scope,
      Effect.promise(() => removeTempDirSettled(root))
    );

    const server = yield* startServer({
      root,
      socketPath: join(root, "d.sock"),
      lockPath: join(root, "d.lock"),
      handlers: handlersIn(root),
      secrets: HostSecrets.memory(),
      relayDefaultUrl: relay.url,
      remoteAgents: { fetch: issuer.fetch },
    }).pipe(Scope.provide(scope));

    const desktop = yield* connectRpcWith(
      DaemonRpcs,
      yield* socketTransport(server.socketPath)
    ).pipe(Scope.provide(scope));

    yield* desktop.client.hello({ ...hello, ...TEST_USER_KEY });

    return desktop.client;
  });

type Desktop = Effect.Success<ReturnType<typeof daemon>>;

const waitConnected = (desktop: Desktop) =>
  Effect.gen(function* () {
    for (;;) {
      const status: RemoteAgentRouteStatus = yield* desktop["remoteAgents.status"]();

      if (status.connected) return status;
      yield* Effect.sleep("25 millis");
    }
  });

const enable = (desktop: Desktop, gateway: TestDevice) =>
  desktop["remoteAgents.enable"]({
    gatewayUrl: GATEWAY,
    resource: RESOURCE,
    account: {
      issuer: issuer.issuer,
      personId: PersonId.make("p1"),
      login: "octocat",
      name: "Octocat",
    },
    grant: ["read", "start", "turn"],
    link: { relayAddress: gateway.address, noiseKey: toBase64Url(gateway.noise.publicKey) },
    hostName: "studio",
    permissionMode: null,
  });

/** The gateway's session to the Host and an RPC client over it; null when refused. */
const openLink = (
  status: RemoteAgentRouteStatus,
  gateway: TestDevice,
  noise = gateway.noise,
  tries?: number
) =>
  Effect.gen(function* () {
    const socket = yield* Effect.promise(() => DeviceSocket.connect(relay.url, gateway.identity));
    const noiseKey = Option.getOrThrow(fromBase64Url(status.host.noiseKey));

    const session = yield* Effect.promise(() =>
      handshake(socket, { address: status.host.relayAddress, noiseKey }, noise, undefined, tries)
    );

    if (session === null) {
      socket.close();

      return null;
    }

    const connection = yield* connectRpcWith(
      RemoteAgentRpcs,
      sessionTransport(socket, status.host.relayAddress, session)
    );

    return { socket, client: connection.client };
  });

test("a gateway with a valid token delegates and reads a session; other people and issuers are refused; off cuts it", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scope = yield* Effect.scope;
        const desktop = yield* daemon(scope);
        const gateway = yield* Effect.promise(makeDevice);

        expect((yield* desktop["remoteAgents.status"]()).state).toBe("off");
        yield* enable(desktop, gateway);
        const status = yield* waitConnected(desktop);

        // Another key from the gateway's address is not the gateway.
        const stranger = yield* Effect.promise(makeDevice);
        expect(yield* openLink(status, gateway, stranger.noise, 2)).toBeNull();

        const link = yield* openLink(status, gateway);

        if (link === null) throw new Error("the gateway's handshake was refused");

        const summary = yield* link.client["remoteAgent.summary"]({ token: yield* token() });
        expect(summary.workspaces).toEqual([{ name: "Polaris" }]);
        // Nothing had listed this Host's Models before the gateway asked.
        expect(summary.harnesses).toEqual([
          { kind: "codex", isDefault: true, models: ["gpt-fixture"] },
        ]);

        const started = yield* link.client["remoteAgent.call"]({
          token: yield* token(),
          tool: "delegate",
          input: {
            host: "studio",
            workspace: "polaris",
            prompt: "Fix the redirect",
            worktree: false,
          },
        });

        expect(started.isError).toBe(false);
        // Neither read may start a Harness's usage check on the Host (ENG-1290).
        expect(asked.filter((refresh) => refresh === "without-usage")).toHaveLength(2);
        expect(
          asked.filter((refresh) => refresh !== "without-usage" && refresh !== "cache-only")
        ).toEqual([]);

        const read = yield* link.client["remoteAgent.call"]({
          token: yield* token(),
          tool: "session",
          input: { session: started.session!.name, wait: 10 },
        });

        expect(read.text).toContain("re: Fix the redirect");
        expect(read.session?.yours).toBe(true);

        const refusals = yield* Effect.all([
          Effect.flip(link.client["remoteAgent.summary"]({ token: yield* token({ sub: "p2" }) })),
          Effect.flip(
            link.client["remoteAgent.summary"]({
              token: yield* token({ iss: "https://evil.test" }),
            })
          ),
        ]);

        expect(refusals.map((error) => error.reason)).toEqual(["person", "issuer"]);

        const on = yield* desktop["remoteAgents.status"]();
        expect(on.agents.map((a) => [a.agent.name, a.sessions])).toEqual([["Claude", 1]]);
        expect(on.gatewayLastSeenAt).not.toBeNull();

        // Off: the open session ends at once, and a new handshake gets no answer.
        yield* desktop["remoteAgents.disable"]();

        // A refusal would mean the Host still answers; a cut session answers nothing.
        const after = yield* link.client["remoteAgent.summary"]({ token: yield* token() }).pipe(
          Effect.timeout("3 seconds"),
          Effect.flip
        );

        expect(after._tag).not.toBe("RemoteAgentRefused");
        expect(yield* openLink(status, gateway, gateway.noise, 2)).toBeNull();
        link.socket.close();
        expect((yield* desktop["remoteAgents.status"]()).agents).toEqual([]);
      })
    )
  );
}, 60_000);
