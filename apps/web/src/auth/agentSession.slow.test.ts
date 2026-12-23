/** The Web App's browser APIs through the actual Account Server, Relay, Daemon and Engine (ADR 0148). */
import { expect } from "bun:test";
import { join } from "node:path";
import { connectRpc, socketTransport } from "@polaris/client";
import {
  Actor,
  ApprovalDecision,
  type LinkedDevice,
  WebAppAnnouncement,
  Command,
  DomainEvent,
  HostStreamItem,
  CommandId,
  Sequence,
  SessionId,
  SessionPlacement,
  SessionStreamItem,
} from "@polaris/protocol";
import { Effect, Exit, Option, Redacted, Schedule, Schema, Stream } from "effect";
import { type Accounts, readJson, startAccounts } from "../../../accounts/src/testing/harness.ts";
import { postgresSuite } from "../../../accounts/src/testing/postgresTests.ts";
import { startRelay } from "../../../daemon/src/linkedDevices/device.testing.ts";
import { scopedTempDir } from "../../../daemon/src/platform/tempDir.testing.ts";
import {
  type LiveRelayHost,
  openRelayHostConnection,
  RelaySocketPool,
} from "../bridge/hostConnection.ts";
import { enroll } from "./passkey.testing.ts";

const { test } = postgresSuite();

const temporary = scopedTempDir("pl-web-", { short: true });

type Owner = Awaited<ReturnType<typeof enroll>>;

type Browser = Awaited<ReturnType<Owner["signIn"]>>;

const command = (value: Command) => ({
  commandId: CommandId.make(crypto.randomUUID()),
  command: value,
});

const waitUntil = (ready: () => boolean, duration: number) =>
  Effect.suspend(() => (ready() ? Effect.void : Effect.fail(new Error("Waiting for Host")))).pipe(
    Effect.retry({ schedule: Schedule.spaced("20 millis") }),
    Effect.timeout(duration)
  );

const start = Effect.fnUntraced(function* (accounts: Accounts, relayUrl: string, legacy: boolean) {
  const root = yield* temporary;

  const fixture = join(
    import.meta.dir,
    "../../../daemon/src/transport/fixtures/webAppHost.testing.ts"
  );

  const child = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.spawn(
        [
          process.execPath,
          fixture,
          root,
          relayUrl,
          accounts.origin,
          accounts.loopback,
          legacy ? "legacy" : "current",
        ],
        {
          env: { POLARIS_HOME: root, HOME: root, PATH: process.env.PATH },
          stdin: "pipe",
          stdout: "pipe",
          stderr: "inherit",
        }
      )
    ),
    (child) =>
      Effect.promise(async () => {
        await child.stdin.end();
        const timer = setTimeout(() => child.kill(), 5000);
        await child.exited;
        clearTimeout(timer);
      })
  );

  yield* Effect.promise(async () => {
    const reader = child.stdout.getReader();
    let output = "";

    while (!output.includes("Test Host listening")) {
      const next = await reader.read();

      if (next.done) throw new Error(`Daemon exited: ${output}`);
      output += new TextDecoder().decode(next.value);
    }

    void (async () => {
      while (!(await reader.read()).done) {
        // Drain until the Host exits.
      }
    })();
  }).pipe(Effect.timeout("15 seconds"));

  return root;
});

const bind = Effect.fnUntraced(function* (
  accounts: Accounts,
  owner: Owner,
  relayDefaultUrl: string,
  legacy: boolean
) {
  const root = yield* start(accounts, relayDefaultUrl, legacy);
  const { client: desktop } = yield* connectRpc(yield* socketTransport(join(root, "d.sock")));

  const greeting = yield* desktop.hello({
    clientName: "Desktop App",
    clientVersion: "0",
    deviceLabel: "Test desktop",
    userKey: Redacted.make("a".repeat(64)),
    capabilities: [],
  });

  yield* desktop["relayRoute.enable"]({});
  const { account, token } = owner;
  const { issuer, personId } = account;
  const body = yield* desktop["webAppAccess.prepare"]({ issuer, personId });

  const pending = yield* Effect.promise(() => accounts.call("POST", "/v1/hosts", { token, body }));
  expect(pending.status).toBe(403);
  yield* Effect.promise(() => owner.approveBinding(body.registration));

  const registration = yield* Effect.promise(async () =>
    readJson(
      await accounts.call("POST", "/v1/hosts", { token, body }),
      Schema.Struct({ hostId: Schema.String, hostCapability: Schema.String })
    )
  );

  expect(registration.hostId).toBe(greeting.host.hostId);

  const enabled = yield* desktop["webAppAccess.enable"]({
    account,
    hostCapability: Redacted.make(registration.hostCapability),
  });

  expect(enabled.state).toBe("on");

  return { desktop, hostId: registration.hostId, root };
});

const open = Effect.fnUntraced(function* (browser: Browser, pool: RelaySocketPool, hostId: string) {
  const descriptor = browser.hosts.hosts().find((host) => host.hostId === hostId);

  if (!descriptor) throw new Error("Bound Host missing from the Web App directory");

  return yield* Effect.acquireRelease(
    Effect.sync(() =>
      openRelayHostConnection({
        descriptor,
        credentials: browser.credentials,
        pool,
        policy: { initialDelayMs: 50, maxDelayMs: 300 },
        pingIntervalMs: 250,
      })
    ),
    (connection) => Effect.promise(connection.close)
  );
});

const work = Effect.fnUntraced(function* (client: LiveRelayHost["client"], linked: LinkedDevice) {
  const host = yield* client
    .subscribeHost({ afterSequence: null })
    .pipe(
      Stream.filter(HostStreamItem.guards.Snapshot),
      Stream.runHead,
      Effect.map(Option.getOrThrow)
    );

  const workspace = host.workspaces.find((w) => w.name === "pilot");

  if (!workspace) throw new Error("Missing Workspace on Web App feed");
  const sessionId = SessionId.make("from-browser");
  const dispatch = (value: Command) => client.dispatch(command(value));

  const events = client
    .subscribeSession({ sessionId, afterSequence: Sequence.make(0), turnLimit: null })
    .pipe(
      Stream.filter(SessionStreamItem.guards.Event),
      Stream.map((item) => item.envelope.event)
    );

  yield* dispatch(
    Command.cases.StartSession.make({
      sessionId,
      workspaceId: workspace.id,
      harness: "codex",
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode: "supervised",
      model: null,
      effort: null,
      prompt: "Read the project",
      attachments: [],
    })
  );

  const first = yield* events.pipe(
    Stream.filter(DomainEvent.guards.TurnEnded),
    Stream.runHead,
    Effect.map(Option.getOrThrow)
  );

  expect(first.turn.status).toBe("completed");
  yield* dispatch(
    Command.cases.SendTurn.make({ sessionId, prompt: "Test the project", attachments: [] })
  );

  const { request } = yield* events.pipe(
    Stream.filter(DomainEvent.guards.ApprovalRequested),
    Stream.runHead,
    Effect.map(Option.getOrThrow)
  );

  expect(request.title).toBe("Test the project");
  const decision = ApprovalDecision.cases.Allow.make({ remember: false });
  yield* dispatch(
    Command.cases.RespondToApproval.make({ sessionId, requestId: request.id, decision })
  );

  const resolved = yield* events.pipe(
    Stream.filter(DomainEvent.guards.ApprovalResolved),
    Stream.runHead,
    Effect.map(Option.getOrThrow)
  );

  expect(resolved).toMatchObject({
    requestId: request.id,
    decision,
    resolvedBy: "Web browser",
    actor: Actor.cases.LinkedDevice.make({ deviceId: linked.id, name: linked.name }),
  });
});

const exercise = Effect.fnUntraced(function* () {
  const accounts = yield* Effect.acquireRelease(
    Effect.promise(() => startAccounts({ webApp: true, secureOrigin: true })),
    (server) => Effect.promise(server.stop)
  );

  const owner = yield* Effect.promise(() => enroll(accounts, 101));

  const relay = yield* Effect.acquireRelease(
    Effect.promise(() => startRelay()),
    (running) => Effect.promise(running.stop)
  );

  const current = yield* bind(accounts, owner, relay.url, false);
  const old = yield* bind(accounts, owner, relay.url, true);
  const { desktop, root, hostId } = current;
  yield* desktop.dispatch(
    command(Command.cases.RegisterWorkspace.make({ path: join(root, "repo"), name: "pilot" }))
  );
  const browser = yield* Effect.promise(owner.signIn);
  expect(browser.account.hostCount).toBe(2);

  const pool = yield* Effect.acquireRelease(
    Effect.sync(() => new RelaySocketPool()),
    (sockets) => Effect.sync(() => sockets.close())
  );

  const connection = yield* open(browser, pool, hostId);
  const legacy = yield* open(browser, pool, old.hostId);
  yield* waitUntil(() => connection.live() !== null, 20000);
  const live = connection.live();

  if (!live) throw new Error("Lost Web App connection");
  const [linked] = yield* desktop["devices.list"]();

  if (!linked) throw new Error("Browser never linked");
  expect(linked.kind).toBe("web-app");
  yield* work(live.client, linked).pipe(Effect.timeout("10 seconds"));
  yield* waitUntil(() => legacy.view().status.state === "needs-attention", 20000);
  expect(legacy.view().status.failure).toMatchObject({
    reason: "protocol-mismatch",
    older: "daemon",
  });

  // Unlike a silent Noise refusal, the renewal RPC distinguishes the person from a key mismatch.
  const other = yield* Effect.promise(async () => (await enroll(accounts, 202)).signIn());
  expect(other.account.hostCount).toBe(0);

  const jwt = yield* Effect.promise(
    () => other.credentials.statement?.(hostId) ?? Promise.resolve(null)
  );

  if (!jwt) throw new Error("Missing second statement");
  expect(
    yield* Effect.flip(
      live.client["webAppAccess.refreshStatement"]({ statement: Redacted.make(jwt) })
    )
  ).toMatchObject({ reason: "person" });
  expect((yield* live.client["devices.list"]()).map((device) => device.id)).toEqual([linked.id]);
  yield* desktop["devices.unlink"]({ id: linked.id });
  yield* waitUntil(() => live.signal.aborted, 20000);

  // A call that hangs until the timeout is a success (`None`), so it can't pass for a refusal.
  const after = yield* Effect.exit(
    live.client["devices.list"]().pipe(Effect.timeoutOption("10 seconds"))
  );

  expect(Exit.isFailure(after)).toBe(true);
});

test("a passkey opens a bound Host for Turns and approvals; older Hosts, another person and Desktop unlink stop access", async () => {
  await Effect.runPromise(Effect.scoped(exercise()));
}, 180000);

test("only a Desktop App can approve the code and the Host announces the replacement passkey", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const accounts = yield* Effect.acquireRelease(
          Effect.promise(() => startAccounts({ webApp: true, secureOrigin: true })),
          (server) => Effect.promise(server.stop)
        );

        const owner = yield* Effect.promise(() => enroll(accounts, 303));

        const relay = yield* Effect.acquireRelease(
          Effect.promise(() => startRelay()),
          (running) => Effect.promise(running.stop)
        );

        const { desktop } = yield* bind(accounts, owner, relay.url, false);
        yield* desktop["webAppAccess.watchAnnouncements"]().pipe(
          Stream.filter((items) => items.some(WebAppAnnouncement.guards.PasskeyAdded)),
          Stream.runHead,
          Effect.timeout("10 seconds")
        );
        const r = yield* Effect.promise(owner.recover);
        const code = Redacted.make(r.code);
        yield* desktop["webAppAccess.approveRecovery"]({ code });
        expect(yield* Effect.flip(desktop["webAppAccess.approveRecovery"]({ code }))).toMatchObject(
          { reason: "recovery-refused" }
        );
        expect((yield* Effect.promise(r.finish)).status).toBe(200);

        const announcements = yield* desktop["webAppAccess.watchAnnouncements"]().pipe(
          Stream.filter((items) =>
            items.some(
              (item) => WebAppAnnouncement.guards.PasskeyAdded(item) && item.passkey.recovery
            )
          ),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
          Effect.timeout("10 seconds")
        );

        expect(
          announcements.filter(WebAppAnnouncement.guards.PasskeyAdded).map((a) => a.passkey.name)
        ).toContain("Recovered");
        expect(
          announcements.filter(WebAppAnnouncement.guards.PasskeyRemoved).map((a) => a.passkey.name)
        ).toEqual(["Laptop"]);
        yield* desktop["webAppAccess.disable"]();
        expect(yield* Effect.flip(desktop["webAppAccess.approveRecovery"]({ code }))).toMatchObject(
          { reason: "route-off" }
        );
      })
    )
  );
}, 60000);
