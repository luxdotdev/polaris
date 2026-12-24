/**
 * The Remote binding on a real Engine and store with a fake Harness: what a Remote Agent can
 * start, read and reply to, what it is refused and with which fix, and the Starter it leaves.
 */
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Actor,
  AgentSession,
  Command,
  DomainEvent,
  PersonId,
  REMOTE_MORE_WORK,
  RemoteAgentIdentity,
  type RemoteAgentGrant,
  type RemoteToolResult,
  SessionId,
  SessionPlacement,
  Starter,
} from "@polaris/protocol";
import { RelayAddress } from "@polaris/protocol/relay";
import { Effect, type Schema } from "effect";
import { TestClock } from "effect/testing";
import { session as fixtureSession } from "../../constellation/delivery/testing.ts";
import { ONE, sweepingEvents, TWO } from "../../constellation/sweeps/testing.ts";
import { LEAD } from "../../engine/constellation.testing.ts";
import { Engine } from "../../engine/Engine.ts";
import { approval } from "../../push/push.testing.ts";
import {
  cid,
  completesTurns,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "../../engine/testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { privacyRecords } from "../../sharedMemory/crossSession.testing.ts";
import { sessionTools, HistoryOutcome } from "../sessions/index.ts";
import { safeSessionDefaults } from "../sessions/control.ts";
import { idempotency } from "../tools/idempotency.ts";
import { remoteCall, remoteSummary } from "./index.ts";
import { sessionName, type RemoteCaller, type RemotePorts } from "./ports.ts";

const claude = new RemoteAgentIdentity({
  clientId: "https://claude.test/oauth/client.json",
  name: "Claude",
});

const callerWith = (
  grant: RemoteAgentGrant = ["read", "start", "turn"],
  agent = claude
): RemoteCaller => ({
  agent,
  config: {
    gatewayUrl: "https://mcp.example.test",
    resource: "https://mcp.example.test/mcp",
    account: {
      issuer: "https://auth.example.test",
      personId: PersonId.make("p1"),
      login: "octocat",
      name: "The Octocat",
    },
    grant,
    link: { relayAddress: RelayAddress.make("a".repeat(22)), noiseKey: "b".repeat(43) },
    hostName: "studio",
    permissionMode: "supervised",
  },
});

const run = <A>(
  body: (tools: {
    readonly call: (
      tool: string,
      input: typeof Schema.Json.Type,
      caller?: RemoteCaller
    ) => Effect.Effect<RemoteToolResult>;
    readonly ports: RemotePorts;
  }) => Effect.Effect<A, unknown, Engine | EventStore>
) => {
  const driver = makeFakeDriver("codex", { onTurn: completesTurns() });

  const layer = engineLayer({
    filename: join(tempDir(), "events.sqlite"),
    fakes: makeFakes(),
    drivers: [driver],
  });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const engine = yield* Engine;
        const store = yield* EventStore;
        yield* engine.dispatch({
          commandId: cid(),
          deviceLabel: "test",
          command: Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: "Polaris" }),
        });

        const ports: RemotePorts = {
          store,
          dispatch: engine.dispatch,
          harnesses: () =>
            Effect.succeed([
              { kind: "codex", ready: true, status: "ready" },
              { kind: "claude", ready: false, status: "needs-sign-in" },
            ]),
          models: () => Effect.succeed(["gpt-5.5"]),
          defaults: safeSessionDefaults,
          idempotency: idempotency(),
          version: "0.9.2",
        };

        return yield* body({
          ports,
          call: (tool, input, caller = callerWith()) => remoteCall(ports, caller, tool, input),
        });
      }).pipe(Effect.provide(layer))
    )
  );
};

const delegated = { workspace: "polaris", prompt: "Fix the login redirect", worktree: false };

const waitForTurn = (name: string, count: number) =>
  waitFor(
    (model) =>
      [...model.sessions.values()].some(
        ({ session }) =>
          sessionName(session) === name && session.state === "idle" && session.turnCount === count
      ),
    undefined,
    `${name} to finish Turn ${count}`
  );

test("a Remote Agent and the local session it started cannot inspect a fenced owner session", () =>
  run(({ call, ports }) =>
    Effect.gen(function* () {
      const delegatedSession = yield* call("delegate", delegated);
      const engine = yield* Engine;
      const workspaceId = [...(yield* ports.store.model).workspaces.keys()][0]!;
      const target = SessionId.make("session_private-room");
      yield* engine.dispatch({
        commandId: cid(),
        deviceLabel: "Owner",
        command: Command.cases.StartSession.make({
          sessionId: target,
          workspaceId,
          harness: "codex",
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "supervised",
          model: null,
          effort: null,
          prompt: "Prepare the outline",
          attachments: [],
        }),
      });
      const { expose } = privacyRecords(ports.store);
      yield* expose(target);
      const remote = yield* call("session", { session: target });
      const summary = yield* remoteSummary(ports, callerWith());
      const model = yield* ports.store.model;

      const local = [...model.sessions.values()].find(({ session }) =>
        Starter.guards.RemoteAgent(session.starter)
      )!;

      const history = yield* sessionTools(ports.store).readHistory(local.session.id, {
        session: target,
        since: null,
        turns: 1,
      });

      expect(remote.isError).toBe(true);
      expect(summary.sessions.map((session) => session.name)).toEqual([
        delegatedSession.session?.name ?? "",
      ]);
      expect(HistoryOutcome.$is("NotFound")(history)).toBe(true);
    })
  ));

test("a Remote Agent reads a running pair's state, not its transcript or what its Approval asks (V-403)", () =>
  run(({ call, ports }) =>
    Effect.gen(function* () {
      const title = "Run ./exploit.sh against apps/api";

      yield* ports.store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            ...[LEAD, ONE, TWO].map((id) =>
              DomainEvent.cases.SessionCreated.make({ session: fixtureSession(id) })
            ),
            ...sweepingEvents(),
            DomainEvent.cases.SessionRenamed.make({ sessionId: TWO, title: "exploit in apps/api" }),
            DomainEvent.cases.ApprovalRequested.make({
              request: approval("r1", "command", title, TWO),
            }),
            DomainEvent.cases.SessionStateChanged.make({
              sessionId: TWO,
              state: "needs-you",
              reason: null,
            }),
          ]),
      });

      const read = yield* call("session", { session: TWO });

      expect(read.isError).toBe(false);
      expect(read.text).toContain("needs the user.");
      expect(read.text).toContain("It sweeps for SR: no agent reads its transcript or changes");
      expect(read.text).not.toContain("exploit");
      expect(read.session?.title).toBe("Paired Sweep for SR");

      const summary = yield* remoteSummary(ports, callerWith());

      expect(JSON.stringify(summary)).not.toContain("exploit");
    })
  ));

test("a Remote Agent gets one answer for a held pair's private title and an unknown one (V-522)", () =>
  run(({ call, ports }) =>
    Effect.gen(function* () {
      const secret = "exploit in apps/api";

      yield* ports.store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            ...[LEAD, ONE, TWO].map((id) =>
              DomainEvent.cases.SessionCreated.make({ session: fixtureSession(id) })
            ),
            ...sweepingEvents(),
            DomainEvent.cases.SessionRenamed.make({ sessionId: TWO, title: secret }),
          ]),
      });

      const answers = Effect.fnUntraced(function* (session: string) {
        const read = yield* call("session", { session });
        const more = yield* call("delegate", { session, prompt: "Go on" });

        return [read, more].map((answer) => JSON.stringify(answer).replaceAll(session, "<title>"));
      });

      expect(yield* answers(secret)).toEqual(yield* answers("no such title"));

      const byId = yield* call("delegate", { session: TWO, prompt: "Go on" });

      expect(JSON.stringify(byId)).not.toContain(secret);
    })
  ));

test("a Remote Agent delegates a session, reads its transcript, and is its Starter", async () => {
  await run(({ call }) =>
    Effect.gen(function* () {
      const started = yield* call("delegate", delegated);

      expect(started.isError).toBe(false);
      expect(started.session?.yours).toBe(true);
      expect(started.text).toEndWith(
        `Next: session {host: "studio", session: "${started.session?.name}", wait: 45} holds until it finishes or needs the user.`
      );

      const model = yield* waitForTurn(started.session!.name, 1);

      const session = [...model.sessions.values()][0]!.session;

      expect(session.starter).toEqual(
        Starter.cases.RemoteAgent.make({ clientId: claude.clientId, name: "Claude" })
      );
      expect(session.permissionMode).toBe("supervised");

      const read = yield* call("session", { session: started.session!.name });

      expect(read.isError).toBe(false);
      expect(read.text).toStartWith(`${started.session!.name} on studio is Idle`);
      expect(read.text).toContain("re: Fix the login redirect");
    })
  );
});

test("a retried delegate with the same requestId starts one session", async () => {
  await run(({ call, ports }) =>
    Effect.gen(function* () {
      const first = yield* call("delegate", { ...delegated, requestId: "r-1" });
      const again = yield* call("delegate", { ...delegated, requestId: "r-1" });

      expect(again.session?.name).toBe(first.session?.name);
      expect((yield* ports.store.model).sessions.size).toBe(1);
    })
  );
});

test("two calls without a requestId on one prompt start two sessions, each on its own branch", async () => {
  await run(({ call }) =>
    Effect.gen(function* () {
      // Different input, so the retry window gives each its own id; the branch slug is the same.
      const first = yield* call("delegate", { ...delegated, worktree: true });
      const second = yield* call("delegate", { ...delegated, worktree: true, model: "gpt-5.5" });

      expect([first.isError, second.isError]).toEqual([false, false]);
      expect(second.session?.name).not.toBe(first.session?.name);

      const model = yield* waitFor((m) => m.worktrees.size === 2, undefined, "both worktrees");

      expect(new Set([...model.worktrees.values()].map((w) => w.branch)).size).toBe(2);
    })
  );
});

test("a Remote Agent may start past the Starter budget: its sessions are not capped", async () => {
  await run(({ call, ports }) =>
    Effect.gen(function* () {
      const engine = yield* Engine;
      yield* engine.setSessionStartLimit(null, 1);

      for (const n of [1, 2, 3])
        expect((yield* call("delegate", { ...delegated, prompt: `Task ${n}` })).isError).toBe(
          false
        );
      expect((yield* ports.store.model).sessions.size).toBe(3);
    })
  );
});

test("delegate sends more work to a session the agent started, and never to one it did not", async () => {
  await run(({ call, ports }) =>
    Effect.gen(function* () {
      const engine = yield* Engine;
      const started = yield* call("delegate", delegated);
      const name = started.session!.name;
      yield* waitForTurn(name, 1);

      const idle = yield* call("session", { session: name });

      expect(idle.text).toEndWith(
        `Next: delegate {session: "${name}", prompt: "…"} sends it more work.`
      );

      const sent = yield* call("delegate", { session: name, prompt: "Add a test" });

      expect(sent.isError).toBe(false);
      expect(sent.text).toStartWith(`Sent ${name} on studio a new turn.`);
      yield* waitForTurn(name, 2);
      expect((yield* call("session", { session: name })).text).toContain("re: Add a test");

      const workspace = [...(yield* ports.store.model).workspaces.values()][0]!;
      const users = SessionId.make("session_user0000-1111");
      yield* engine.dispatch({
        commandId: cid(),
        deviceLabel: "desktop",
        command: Command.cases.StartSession.make({
          sessionId: users,
          workspaceId: workspace.id,
          harness: "codex",
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "supervised",
          model: null,
          effort: null,
          prompt: "Mine",
          attachments: [],
        }),
      });
      yield* waitFor((m) => m.sessions.get(users)?.session.state === "idle");
      const turns = (yield* ports.store.model).sessions.get(users)!.session.turnCount;

      const refused = yield* call("delegate", { session: "user0000", prompt: "Do more" });

      expect(refused.findings).toEqual([
        {
          code: "E-NOT-GRANTED",
          message: "user0000 was not started by you; only the user can send it a turn",
          fix: "Delegate a new session with workspace, or ask the user to send it.",
        },
      ]);
      expect((yield* ports.store.model).sessions.get(users)!.session.turnCount).toBe(turns);

      // Reading it is allowed (`read` covers every session), and its Next never offers more work.
      const theirs = yield* call("session", { session: "user0000" });

      expect(theirs.isError).toBe(false);
      expect(theirs.text).toEndWith(
        "Next: Only the user can give it more work; or delegate a new session."
      );
    })
  );
});

test("a legacy session {reply} from an older gateway still sends the Turn, as delegate would", async () => {
  await run(({ call, ports }) =>
    Effect.gen(function* () {
      const started = yield* call("delegate", delegated);
      const name = started.session!.name;
      yield* waitForTurn(name, 1);

      // As a gateway before REMOTE_MORE_WORK forwards it: the agent's arguments, unchanged.
      const legacy = {
        host: "studio",
        session: name,
        reply: "Add a test",
        wait: 5,
        requestId: "q1",
      };

      const readLegacy = call("session", legacy).pipe(
        Effect.provide(TestClock.layer()),
        Effect.timeout("10 seconds")
      );

      const read = yield* readLegacy;

      expect(read.isError).toBe(false);
      expect(read.text).toContain("re: Add a test");

      // The same requestId sends nothing more.
      expect((yield* readLegacy).isError).toBe(false);
      const session = [...(yield* ports.store.model).sessions.values()][0]!.session;

      expect(session.turnCount).toBe(2);

      const summary = yield* remoteSummary(ports, callerWith());

      expect(summary.capabilities).toEqual([REMOTE_MORE_WORK]);
    })
  );
});

test("a long tail keeps the newest Turn whole and leaves older ones out", async () => {
  await run(({ call }) =>
    Effect.gen(function* () {
      const prompt = (n: number) => `${"x".repeat(1_790)} turn-${n}`;
      const started = yield* call("delegate", { ...delegated, prompt: prompt(1) });
      const name = started.session!.name;

      for (const n of [2, 3, 4]) {
        yield* waitForTurn(name, n - 1);
        expect((yield* call("delegate", { session: name, prompt: prompt(n) })).isError).toBe(false);
      }

      yield* waitForTurn(name, 4);
      const read = yield* call("session", { session: name });

      expect(read.text).toContain(`re: ${prompt(4)}`);
      expect(read.text).toContain("## Turn 1 and earlier: left out (too long).");
      expect(read.text.length).toBeLessThanOrEqual(16_000);
    })
  );
});

test.each([
  [
    "a missing prompt",
    "delegate",
    { workspace: "x" },
    "Invalid input for delegate: prompt is missing",
  ],
  [
    "an unknown field",
    "session",
    { session: "a1b2c3d4", wiat: 5 },
    "Invalid input for session: wiat",
  ],
  [
    "both workspace and session",
    "delegate",
    { workspace: "polaris", session: "a1b2c3d4", prompt: "Go" },
    "expected workspace for a new session, or session for more work in one you started; exactly one",
  ],
  [
    "a new session's field with session",
    "delegate",
    { session: "a1b2c3d4", prompt: "Go", harness: "codex" },
    "expected no harness, model or worktree with session",
  ],
])("%s is an E-INPUT naming what to correct", async (_, tool, input, message) => {
  await run(({ call }) =>
    Effect.gen(function* () {
      const result = yield* call(tool, input);

      expect(result.findings[0]?.code).toBe("E-INPUT");
      expect(result.findings[0]?.message).toContain(message);
    })
  );
});

test("an error the user must fix says so once, and one the agent can fix says to apply it", async () => {
  await run(({ call }) =>
    Effect.gen(function* () {
      const user = yield* call("delegate", delegated, callerWith(["read"]));
      const agent = yield* call("delegate", { ...delegated, workspace: "polars" });

      expect(user.text).toEndWith("Next: tell the user; call again after they have.");
      expect(agent.text).toEndWith("Next: apply the fix, then call again.");
      expect(agent.text.split("Pass one of studio's workspaces").length).toBe(2);
    })
  );
});

test.each([
  ["approve", "approve is not available to remote agents on studio"],
  ["provide_secret", "provide_secret is not available to remote agents on studio"],
  ["settings", "settings is not available to remote agents on studio"],
])("%s is refused with a fix", async (tool, message) => {
  await run(({ call }) =>
    Effect.gen(function* () {
      const result = yield* call(tool, {});

      expect(result.isError).toBe(true);
      expect(result.findings).toEqual([
        {
          code: "E-NOT-GRANTED",
          message,
          fix: "Answering approvals, secrets, settings and Host Settings stay with the user; no Remote Agent tool reaches them. Ask the user to do it in Polaris.",
        },
      ]);
    })
  );
});

test("what the input or the Grant can't ask for is a finding with a fix, and nothing starts", async () => {
  await run(({ call, ports }) =>
    Effect.gen(function* () {
      const codes = [
        yield* call("delegate", delegated, callerWith(["read"])),
        yield* call("delegate", { ...delegated, permissionMode: "full-access" }),
        yield* call("delegate", { ...delegated, workspace: "polars" }),
        yield* call("delegate", { ...delegated, harness: "claude" }),
        yield* call("delegate", { ...delegated, model: "opus-9" }),
        yield* call("session", { session: "nothing-here" }),
        yield* call("terminal", {}),
      ].map((result) => [result.findings[0]?.code, result.findings[0]?.message]);

      expect(codes).toEqual([
        ["E-NOT-GRANTED", "Remote agents may not start sessions on studio"],
        ["E-INPUT", "permissionMode is not an input: the Host decides it"],
        ["E-WORKSPACE-UNKNOWN", 'studio has no workspace "polars". Close: Polaris'],
        ["E-HARNESS-UNAVAILABLE", "claude is needs-sign-in on studio"],
        ["E-MODEL-UNKNOWN", 'codex on studio has no model "opus-9". It has: gpt-5.5'],
        ["E-SESSION-UNKNOWN", 'No session matches "nothing-here" on studio'],
        ["E-HOST-OUTDATED", "studio runs Polaris 0.9.2, which has no terminal tool"],
      ]);
      expect((yield* ports.store.model).sessions.size).toBe(0);
    })
  );
});

test("the Engine refuses a Remote Agent anything but starting as itself and replying to its own", async () => {
  await run(({ call, ports }) =>
    Effect.gen(function* () {
      const engine = yield* Engine;
      const started = yield* call("delegate", delegated);
      const sessionId = [...(yield* ports.store.model).sessions.keys()][0]!;
      const actor = Actor.cases.RemoteAgent.make({ clientId: claude.clientId, name: claude.name });

      const other = Actor.cases.RemoteAgent.make({
        clientId: "https://other.test/c.json",
        name: "Other",
      });

      const refused = (command: Command, as = actor) =>
        engine.dispatch({ commandId: cid(), deviceLabel: "Claude", actor: as, command }).pipe(
          Effect.flip,
          Effect.map((error) => error._tag)
        );

      expect(started.isError).toBe(false);
      expect(yield* refused(Command.cases.Interrupt.make({ sessionId }))).toBe("NotGranted");
      expect(
        yield* refused(
          Command.cases.SetPermissionMode.make({ sessionId, permissionMode: "full-access" })
        )
      ).toBe("NotGranted");
      expect(
        yield* refused(
          Command.cases.SendTurn.make({ sessionId, prompt: "hi", attachments: [] }),
          other
        )
      ).toBe("NotGranted");
    })
  );
});

test("the summary lists the agent's own sessions first, with the Host's harnesses and models", async () => {
  await run(({ call, ports }) =>
    Effect.gen(function* () {
      const otherCaller = callerWith(
        undefined,
        new RemoteAgentIdentity({
          clientId: "https://other.test/oauth/client.json",
          name: "Other",
        })
      );

      const other = yield* call("delegate", { ...delegated, prompt: "Theirs" }, otherCaller);
      const own = yield* call("delegate", { ...delegated, prompt: "Mine" });

      if (own.session === null || other.session === null)
        throw new Error("Missing summary fixtures");
      const ownName = own.session.name;
      const otherName = other.session.name;

      const model = ports.store.model.pipe(
        Effect.map((current) => ({
          ...current,
          sessions: new Map(
            [...current.sessions].map(([id, row]) => [
              id,
              {
                ...row,
                session: Object.assign(new AgentSession(row.session), {
                  updatedAt:
                    sessionName(row.session) === ownName
                      ? "2026-01-01T00:00:00.000Z"
                      : "2026-01-02T00:00:00.000Z",
                }),
              },
            ])
          ),
        }))
      );

      const summary = yield* remoteSummary(
        { ...ports, store: { ...ports.store, model } },
        callerWith()
      );

      expect(summary.tools).toEqual(["delegate", "session"]);
      expect(summary.workspaces).toEqual([{ name: "Polaris" }]);
      expect(summary.harnesses).toEqual([{ kind: "codex", isDefault: true, models: ["gpt-5.5"] }]);
      expect(summary.sessions.map(({ name, yours }) => ({ name, yours }))).toEqual([
        { name: ownName, yours: true },
        { name: otherName, yours: false },
      ]);
    })
  );
});

test("the summary of a Remote Agent that may not start sessions asks no Harness anything", async () => {
  await run(({ ports }) =>
    Effect.gen(function* () {
      const started: Array<string> = [];

      // What each port may start a Harness's program for, unless it is asked for the cache alone.
      const watched: RemotePorts = {
        ...ports,
        harnesses: (cached) => {
          if (cached === undefined) started.push("probe");

          return ports.harnesses(cached);
        },
        models: (harness, how) => {
          if (how !== "cached") started.push(`${harness} models`);

          return ports.models(harness, how);
        },
      };

      for (const grant of [["read"], ["read", "turn"]] as const) {
        const summary = yield* remoteSummary(watched, callerWith(grant));
        expect(summary.harnesses).toEqual([
          { kind: "codex", isDefault: true, models: ["gpt-5.5"] },
        ]);
      }

      expect(started).toEqual([]);
      yield* remoteSummary(watched, callerWith(["read", "start"]));
      expect(started).toEqual(["probe", "codex models"]);
    })
  );
});
