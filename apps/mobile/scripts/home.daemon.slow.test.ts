/**
 * Home against a real Daemon over the dev bridge: a bench agent session's command approval and
 * question land under needs you, and answering them from Home resolves them on the Host.
 */
import { launchDaemon, type TestDaemon } from "@polaris/sdk/testing";
import {
  ApprovalDecision,
  Command,
  Sequence,
  SessionId,
  SessionPlacement,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Predicate, Stream } from "effect";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { followHost, type FollowedHost } from "../src/home/feed/follow.ts";
import { buildHome, type SessionRow } from "../src/home/model/home.ts";
import { stay } from "../src/home/feed/visits.ts";
import { newCommandId, type Reply, respond } from "../src/home/model/respond.ts";
import { devBridgeTransport } from "../src/runtime/devBridge.ts";
import { type HostConnection, openHostConnection } from "../src/runtime/hostConnection.ts";
import { type DevBridgeServer, startDevBridge } from "./devBridge.ts";
import { stillWaiting } from "../../../tooling/test/stillWaiting.ts";

let daemon: TestDaemon;

let bridge: DevBridgeServer;

let connection: HostConnection;

let workspaceId: WorkspaceId;

let latest: FollowedHost | null = null;

let stopFollowing = () => {};

const until = async <A>(read: () => A | undefined, what: string): Promise<A> => {
  const arrived = stillWaiting(() => what);

  for (;;) {
    const value = read();

    if (value !== undefined) {
      arrived();

      return value;
    }

    await Bun.sleep(50);
  }
};

beforeAll(async () => {
  daemon = await launchDaemon();
  bridge = startDevBridge(daemon.socketPath);
  workspaceId = WorkspaceId.make(await daemon.registerWorkspace());
  connection = openHostConnection({
    hostId: daemon.hostId,
    name: "Dev Daemon",
    transport: devBridgeTransport({
      hostId: daemon.hostId,
      port: bridge.port,
      token: bridge.token,
    }),
  });
  stopFollowing = followHost(connection, (followed) => {
    latest = followed;
  });
  await until(() => latest?.seen || undefined, "the host feed");
}, 60_000);

afterAll(async () => {
  stopFollowing();
  await connection.close();
  bridge.stop();
  await daemon.stop();
});

const needsYou = (): ReadonlyArray<SessionRow> =>
  latest === null
    ? []
    : buildHome(
        [{ hostId: daemon.hostId, name: "Dev Daemon", connection: "connected", followed: latest }],
        null
      ).sections.needsYou;

/** A supervised bench agent session whose first item asks for approval. */
interface BenchScript {
  readonly approvalCommand?: string;
  readonly approvalApp?: { readonly kind: "app" | "headed-input"; readonly name: string };
  readonly approvalQuestion?: {
    readonly question: string;
    readonly choices: ReadonlyArray<string>;
  };
}

const start = async (script: BenchScript) => {
  const sessionId = SessionId.make(`home-${crypto.randomUUID()}`);

  await connection.run((client) =>
    client.dispatch({
      commandId: newCommandId(),
      command: Command.cases.StartSession.make({
        sessionId,
        workspaceId,
        harness: "claude",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: `bench:${JSON.stringify({ items: 1, approvalEvery: 1, ...script })}`,
        attachments: [],
      }),
    })
  );

  return sessionId;
};

const asked = (sessionId: SessionId) =>
  until(
    () => needsYou().find((row) => row.session.id === sessionId && row.approval !== null),
    "the approval under needs you"
  );

/** By the request: the session itself may need the user again at once. */
const cleared = (row: SessionRow) =>
  until(
    () => (needsYou().some((r) => r.approval?.id === row.approval?.id) ? undefined : true),
    "the answered request to leave needs you"
  );

/** The decision the Host recorded for the session's approval. */
const resolution = (sessionId: SessionId): Promise<ApprovalDecision> =>
  connection.run((client) =>
    client.subscribeSession({ sessionId, afterSequence: Sequence.make(0), turnLimit: null }).pipe(
      Stream.map((item) =>
        Predicate.isTagged(item, "Event") &&
        Predicate.isTagged(item.envelope.event, "ApprovalResolved")
          ? item.envelope.event.decision
          : null
      ),
      Stream.filter(Predicate.isNotNull),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption)
    )
  );

const answer = (row: SessionRow, reply: Reply) => {
  const approval = row.approval;

  if (approval === null) throw new Error("the row has no approval");

  return connection.run((client) => respond(client, approval, reply));
};

test.each([
  ["Approve", { kind: "approve" }, ApprovalDecision.cases.Allow.make({ remember: false })],
  ["Always here", { kind: "always" }, ApprovalDecision.cases.Allow.make({ remember: true })],
  ["Deny", { kind: "deny" }, ApprovalDecision.cases.Deny.make({ reason: null })],
] as const)(
  "%s on a command resolves it on the Host",
  async (_, reply, decision) => {
    const sessionId = await start({ approvalCommand: "cargo build --release" });
    const row = await asked(sessionId);

    expect(row.approval?.detail).toBe("cargo build --release");
    await answer(row, reply);
    await cleared(row);
    expect(await resolution(sessionId)).toEqual(decision);
  },
  60_000
);

test("a question is answered with one of its choices", async () => {
  const sessionId = await start({
    approvalQuestion: { question: "Monthly or annually?", choices: ["Annual", "Monthly"] },
  });

  const row = await asked(sessionId);

  expect(row.approval?.kind).toBe("question");
  expect(row.approval?.options).toEqual(["Annual", "Monthly"]);
  await answer(row, { kind: "answer", text: "Annual" });
  await cleared(row);
  expect(await resolution(sessionId)).toMatchObject(
    ApprovalDecision.cases.Answer.make({ text: "Annual" })
  );
}, 60_000);

test.each([
  ["app", { kind: "always" }, "Allow", true],
  ["app", { kind: "approve" }, "Allow", false],
  ["headed-input", { kind: "approve" }, "Allow", false],
  ["headed-input", { kind: "deny" }, "Deny", null],
] as const)(
  "a %s approval answered %o from Home is recorded on the Host",
  async (kind, reply, tag, remember) => {
    const sessionId = await start({ approvalApp: { kind, name: "Simulator" } });
    const row = await asked(sessionId);

    expect(row.approval?.kind).toBe(kind);
    await answer(row, reply);
    await cleared(row);
    const decision = await resolution(sessionId);

    expect([decision._tag, "remember" in decision ? decision.remember : null]).toEqual([
      tag,
      remember,
    ]);
  },
  60_000
);

test("a visit to a finished session clears Unseen on the Host", async () => {
  const sessionId = await start({ approvalCommand: "true" });

  await answer(await asked(sessionId), { kind: "approve" });
  const unseen = () => latest?.state.sessions.get(sessionId)?.unseenSince;
  const since = await until(() => unseen() ?? undefined, "the finished Turn to leave it Unseen");

  stay(
    { sessionId, since },
    (command) =>
      void connection.run((client) => client.dispatch({ commandId: newCommandId(), command })),
    (run) => {
      run();

      return () => undefined;
    }
  );
  await until(() => (unseen() === null ? true : undefined), "the Host to say it was seen");
}, 60_000);
