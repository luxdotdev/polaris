/**
 * What the live rig does as the Desktop App: user access to the throwaway Daemon, a Workspace,
 * the README's "Turning the route on" steps 1 to 5, a session the user starts, and off.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connectRpc, type DaemonClient, socketTransport } from "@polaris/client";
import {
  Command,
  CommandId,
  PersonId,
  RelayParty,
  type RemoteAgentRouteStatus,
  SessionId,
  SessionPlacement,
  WorkspaceId,
} from "@polaris/protocol";
import { TEST_USER_KEY } from "@polaris/sdk/testing";
import { Effect, Exit, Match, Option, Redacted, Schema, Scope, Stream } from "effect";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

/** The Desktop App's user-access connection; `close` ends it. */
export const connectDesktop = async (socketPath: string) => {
  const scope = Effect.runSync(Scope.make());

  const client = await run(
    Scope.provide(
      Effect.gen(function* () {
        const connection = yield* connectRpc(yield* socketTransport(socketPath));

        yield* connection.client.hello({
          clientName: "live-rig",
          clientVersion: "0.0.0",
          deviceLabel: "Desktop",
          capabilities: [],
          userKey: Redacted.make(TEST_USER_KEY),
        });

        return connection.client;
      }),
      scope
    )
  );

  return { client, close: () => run(Scope.close(scope, Exit.void)) };
};

/** A git repository registered as the Workspace `polaris`; resolves with its id. */
export const registerWorkspace = async (desktop: DaemonClient, dir: string) => {
  const repo = join(dir, "polaris");
  mkdirSync(repo);
  const git = (...args: Array<string>) => Bun.spawnSync(["git", ...args], { cwd: repo });

  git("init", "-q");
  git("config", "user.email", "live-rig@example.com");
  git("config", "user.name", "Live rig");
  writeFileSync(
    join(repo, "README.md"),
    "A throwaway Workspace for the Remote Agents live check.\n"
  );
  git("add", "-A");
  git("commit", "-qm", "init");

  await run(
    desktop.dispatch({
      commandId: CommandId.make(crypto.randomUUID()),
      command: Command.cases.RegisterWorkspace.make({ path: repo, name: "polaris" }),
    })
  );

  const head = await run(Stream.runHead(desktop.subscribeHost({ afterSequence: null })));

  const workspace = Option.isSome(head)
    ? Match.value(head.value).pipe(
        Match.tag("Snapshot", ({ workspaces }) => workspaces.find((w) => w.name === "polaris")),
        Match.orElse(() => undefined)
      )
    : undefined;

  if (workspace === undefined) throw new Error("the Workspace polaris is not in the snapshot");

  return workspace.id;
};

export interface RouteTarget {
  readonly accounts: string;
  readonly gateway: string;
  readonly relayUrl: string;
  /** The person's Account Server session token, from the Desktop App's sign-in. */
  readonly session: string;
}

const Me = Schema.Struct({ personId: Schema.String, login: Schema.String });

const Answered = Schema.Struct({
  name: Schema.String,
  link: RelayParty,
  resource: Schema.String,
  issuer: Schema.String,
});

const bearer = (token: string): RequestInit => ({
  headers: { authorization: `Bearer ${token}` },
});

const post = (token: string, body: { readonly resource: string }): RequestInit => ({
  method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  body: JSON.stringify(body),
});

const json = async <S extends Schema.ConstraintDecoder<unknown>>(
  response: Response,
  schema: S,
  what: string
) => {
  if (!response.ok) throw new Error(`${what}: ${response.status} ${await response.text()}`);

  return Schema.decodeUnknownPromise(schema)(await response.json());
};

/** Steps 1 to 5 of the gateway README's "Turning the route on", then waits for connected. */
export const turnOn = async (desktop: DaemonClient, target: RouteTarget) => {
  const resource = `${target.gateway}/mcp`;
  await run(desktop["relayRoute.setUrl"]({ url: target.relayUrl }));
  const { host } = await run(desktop["remoteAgents.status"]());

  const me = await json(
    await fetch(`${target.accounts}/v1/me`, bearer(target.session)),
    Me,
    "GET /v1/me"
  );

  const { jwt } = await json(
    await fetch(
      `${target.accounts}/v1/remote-agents/registration`,
      post(target.session, { resource })
    ),
    Schema.Struct({ jwt: Schema.String }),
    "registration token"
  );

  const answered = await json(
    await fetch(`${target.gateway}/v1/hosts/${host.hostId}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json" },
      body: JSON.stringify({
        name: "studio",
        relayAddress: host.relayAddress,
        noiseKey: host.noiseKey,
        relayUrl: host.relayUrl,
      }),
    }),
    Answered,
    "PUT /v1/hosts"
  );

  if (answered.issuer !== target.accounts || answered.resource !== resource)
    throw new Error(`the gateway named ${answered.issuer} and ${answered.resource}`);

  await run(
    desktop["remoteAgents.enable"]({
      gatewayUrl: target.gateway,
      resource: answered.resource,
      account: {
        issuer: answered.issuer,
        personId: PersonId.make(me.personId),
        login: me.login,
        name: me.login,
      },
      grant: ["read", "start", "turn"],
      link: answered.link,
      hostName: answered.name,
      permissionMode: null,
    })
  );

  await connected(desktop);

  return me.login;
};

const connected = async (desktop: DaemonClient) => {
  const deadline = Date.now() + 30_000;

  for (;;) {
    const status: RemoteAgentRouteStatus = await run(desktop["remoteAgents.status"]());

    if (status.connected) return;

    if (Date.now() > deadline) throw new Error("the route never connected");
    await Bun.sleep(100);
  }
};

/** A session the user starts in `polaris`, as the Desktop App would; a Remote Agent may only read it. */
export const startUserSession = async (desktop: DaemonClient, workspaceId: string) => {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");

  await run(
    desktop.dispatch({
      commandId: CommandId.make(crypto.randomUUID()),
      command: Command.cases.StartSession.make({
        sessionId: SessionId.make(`session_${id}`),
        workspaceId: WorkspaceId.make(workspaceId),
        harness: "claude",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "Started by the user in the Desktop App",
        attachments: [],
      }),
    })
  );

  return `session_${id}`;
};

/** Off, Host first: every Remote Agent is cut at once. */
export const turnOff = (desktop: DaemonClient) => run(desktop["remoteAgents.disable"]());
