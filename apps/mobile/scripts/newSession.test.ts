/**
 * A new session's calls against the real Daemon through the app's HostConnection and the dev bridge:
 * the first send makes an agent session in the chosen workspace, with the Harness, Model and placement picked.
 */
import { launchDaemon, type TestDaemon } from "@polaris/sdk/testing";
import { SessionId, SessionStreamItem, WorkspaceId } from "@polaris/protocol";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect, Option, Stream } from "effect";
import { startDevBridge, type DevBridgeServer } from "./devBridge.ts";
import { devBridgeTransport } from "../src/runtime/devBridge.ts";
import { type HostConnection, openHostConnection } from "../src/runtime/hostConnection.ts";
import { mayStopSubagents } from "../src/runtime/deviceMay.ts";
import { newSessionApi, sheetHost } from "../src/newSession/connect.ts";
import { defaultHarness, harnessOptions } from "../src/newSession/harness.ts";
import { forkableIn, type ForkTurn, ForkView } from "../src/newSession/forkSource.ts";
import { newCommandId } from "../src/newSession/latch.ts";
import { forkStart, sendFork } from "../src/newSession/sendFork.ts";
import {
  branchFromPrompt,
  newSessionId,
  hasPlanMode,
  permissionModeOn,
  startCommand,
} from "../src/newSession/model.ts";

let daemon: TestDaemon;

let bridge: DevBridgeServer;

let connection: HostConnection;

let workspaceId: string;

const connected = () =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("never connected")), 20_000);

    const check = () => {
      if (connection.status().state !== "connected") return;
      clearTimeout(timer);
      stop();
      resolve();
    };

    const stop = connection.subscribe(check);

    check();
  });

beforeAll(async () => {
  daemon = await launchDaemon();
  bridge = startDevBridge(daemon.socketPath);
  workspaceId = await daemon.registerWorkspace();
  connection = openHostConnection({
    hostId: daemon.hostId,
    name: "Vega Studio",
    transport: devBridgeTransport({
      hostId: daemon.hostId,
      port: bridge.port,
      token: bridge.token,
    }),
  });
  await connected();
}, 60_000);

afterAll(async () => {
  await connection.close();
  bridge.stop();
  await daemon.stop();
});

/** The session as the app's own client reads it: it announces `session.plan-mode`. */
const sessionIn = (sessionId: string) =>
  connection.run((client) =>
    client
      .subscribeSession({ sessionId: SessionId.make(sessionId), afterSequence: null, turnLimit: 0 })
      .pipe(
        Stream.filter(SessionStreamItem.guards.Snapshot),
        Stream.runHead,
        Effect.map((snapshot) => Option.getOrThrow(snapshot).session)
      )
  );

test("the Host reads as its own name, connected, on this network", () => {
  const host = sheetHost(connection, null);

  expect(host).toMatchObject({ hostName: "Vega Studio", state: "connected", route: "network" });
  expect(permissionModeOn(host, undefined)).toBe("auto");
  expect(host.homeDir).not.toBeNull();
  // This Daemon takes a Linked Device's fork and Stop, so it says so.
  expect(host.forkable).toEqual([]);
  expect(mayStopSubagents(host.capabilities)).toBe(true);
});

test("the first send makes a real agent session on a new worktree with the chosen harness", async () => {
  const api = newSessionApi([connection]);
  const harness = defaultHarness(harnessOptions(await api.availability(daemon.hostId)), new Map());

  if (harness === null) throw new Error("no harness ready on the test Daemon");
  const { models } = await api.models(daemon.hostId, harness);
  const model = models.find((m) => !m.isDefault) ?? null;
  const sessionId = newSessionId();
  const prompt = "Sketch how the relay could resume a dropped phone connection";

  await api.dispatch(
    daemon.hostId,
    newCommandId(),
    startCommand({
      sessionId,
      workspaceId: WorkspaceId.make(workspaceId),
      harness,
      model: model?.id ?? null,
      prompt,
      newWorktree: true,
      permissionMode: "plan",
      capabilities: connection.status().capabilities,
    })
  );

  const session = await sessionIn(sessionId);

  expect(hasPlanMode(sheetHost(connection, null))).toBe(true);
  expect(session).toMatchObject({
    workspaceId,
    harness,
    permissionMode: "plan",
    model: model?.id ?? null,
  });
  expect(session.cwd.endsWith(branchFromPrompt(prompt, sessionId))).toBe(true);
}, 60_000);

test("Fork a turn lists a session's finished Turns, forks one and sends the prompt to the fork", async () => {
  const api = newSessionApi([connection]);
  const { hostId } = daemon;
  const harness = defaultHarness(harnessOptions(await api.availability(hostId)), new Map());

  if (harness === null) throw new Error("no harness ready on the test Daemon");
  const parent = newSessionId();

  await api.dispatch(
    hostId,
    newCommandId(),
    startCommand({
      sessionId: parent,
      workspaceId: WorkspaceId.make(workspaceId),
      harness,
      model: null,
      prompt: "Sketch the relay",
      newWorktree: false,
      permissionMode: "auto",
      capabilities: connection.status().capabilities,
    })
  );

  const finished = Promise.withResolvers<ForkTurn>();

  const stop = api.followTurns(hostId, parent, (turns) => {
    const [latest] = turns.kind === "ready" ? turns.value : [];

    if (latest !== undefined) finished.resolve(latest);
  });

  const turn = await finished.promise;

  stop();
  expect(turn).toMatchObject({ number: 1, prompt: "Sketch the relay" });

  const { title, state, turnCount, updatedAt } = await sessionIn(parent);
  const listed = { id: parent, workspaceId, harness, title, state, turnCount, updatedAt };
  const [session] = forkableIn([listed], workspaceId);

  if (session === undefined) throw new Error("the session isn't listed");
  const fork = newSessionId();

  const command = forkStart(
    ForkView.Ready({ session, turn }),
    fork,
    {
      model: null,
      effort: null,
      daybreak: false,
    },
    connection.status().capabilities
  );

  if (command === null) throw new Error("nothing to fork");

  const unsent = await sendFork(api, hostId, newCommandId(), command, {
    sessionId: fork,
    text: "Now the tests",
    attachments: [],
  });

  expect(unsent).toBeNull();
  expect(await sessionIn(fork)).toMatchObject({ parentSessionId: parent, harness, turnCount: 1 });
}, 60_000);
