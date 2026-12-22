import { hostSettings } from "../settings/index.ts";
import { hostSessionDefaultsAt } from "../mcp/sessions/defaults.ts";
import { sessionControlTool } from "../mcp/tools/history.ts";
import { sessionTools } from "../mcp/sessions/index.ts";
import { sessionControl } from "../mcp/sessions/control.ts";
import { patchSession } from "../store/patch.ts";
import { EventJson } from "../store/eventJson.ts";
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Actor,
  ApprovalDecision,
  Attachment,
  AttachmentId,
  DomainEvent,
  NotFound,
  PairingId,
  Command,
  QueuedTurn,
  RequestId,
  SessionId,
  SessionPlacement,
  ShareTarget,
  Starter,
  TurnId,
} from "@polaris/protocol";
import { Effect, Fiber, Result, Predicate } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { privacyRecords } from "../sharedMemory/crossSession.testing.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  type FakeHarnessSession,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

const root = SessionId.make("starter");

const setup = Effect.gen(function* () {
  const engine = yield* Engine;
  yield* engine.dispatch({
    commandId: cid(),
    deviceLabel: "test",
    command: Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }),
  });
  const store = yield* EventStore;
  const workspace = [...(yield* store.model).workspaces.values()][0]!;

  const start = (sessionId: SessionId, agentSessionId?: SessionId) =>
    engine.dispatch({
      commandId: cid(),
      deviceLabel: "test",
      agentSessionId,
      command: Command.cases.StartSession.make({
        sessionId,
        workspaceId: workspace.id,
        harness: "codex",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "Work",
        attachments: [],
      }),
    });

  yield* start(root);
  yield* waitFor((m) => m.sessions.get(root)?.session.state === "working");

  const allow = (
    sessionId: SessionId,
    remember: boolean,
    grantScope: "session" | "workspace" = "session"
  ) =>
    Effect.gen(function* () {
      const model = yield* waitFor((m) =>
        [...(m.sessions.get(sessionId)?.pending.values() ?? [])].some((r) => r.kind === "grant")
      );

      const request = [...model.sessions.get(sessionId)!.pending.values()].find(
        (r) => r.kind === "grant"
      )!;

      yield* engine.dispatch({
        commandId: cid(),
        deviceLabel: "test",
        command: Command.cases.RespondToApproval.make({
          sessionId,
          requestId: request.id,
          decision: ApprovalDecision.cases.Allow.make(
            remember ? { remember, grantScope } : { remember }
          ),
        }),
      });
    });

  return { engine, store, start, allow };
});

const run = (
  program: Effect.Effect<void, unknown, Engine | EventStore>,
  driver = makeFakeDriver("codex"),
  fakes = makeFakes()
) =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(
        engineLayer({ filename: join(tempDir(), "state.sqlite"), fakes, drivers: [driver] })
      )
    )
  );

test("an agent start asks; always for this session persists authority and the sixth start is refused", () =>
  run(
    Effect.gen(function* () {
      const { store, start, allow, engine } = yield* setup;
      const first = SessionId.make("child-1");
      const pending = yield* Effect.forkChild(start(first, root));
      yield* waitFor((m) => m.sessions.get(root)?.session.state === "needs-you");
      expect((yield* store.model).sessions.has(first)).toBe(false);
      yield* allow(root, true);
      yield* Fiber.join(pending);
      expect((yield* store.model).sessions.get(first)?.session.starter).toEqual(
        Starter.cases.AgentSession.make({ sessionId: root })
      );

      for (let i = 2; i <= 5; i++) yield* start(SessionId.make(`child-${i}`), root);
      expect((yield* store.model).sessions.get(root)?.pending.size).toBe(0);
      const refused = yield* Effect.result(start(SessionId.make("child-6"), root));
      expect(
        Result.isFailure(refused) &&
          ("reason" in refused.failure ? refused.failure.reason : refused.failure.message)
      ).toContain("start budget of 5");
      yield* engine.setSessionStartLimit(root, 6);
      yield* start(SessionId.make("child-6"), root);
      expect((yield* store.model).sessions.size).toBe(7);
    })
  ));

test("nested starts count against every Starter and another session's Turn always asks", () =>
  run(
    Effect.gen(function* () {
      const { store, start, allow, engine } = yield* setup;
      const child = SessionId.make("child");
      const starting = yield* Effect.forkChild(start(child, root));
      yield* allow(root, true, "workspace");
      yield* Fiber.join(starting);
      yield* waitFor((m) => m.sessions.get(child)?.session.state === "working");

      for (let i = 0; i < 4; i++) yield* start(SessionId.make(`grandchild-${i}`), child);
      const refused = yield* Effect.result(start(SessionId.make("too-deep"), child));
      expect(
        Result.isFailure(refused) &&
          ("reason" in refused.failure ? refused.failure.reason : refused.failure.message)
      ).toContain("starter has reached its start budget");
      const outsider = SessionId.make("outsider");
      yield* start(outsider);

      const sending = yield* Effect.forkChild(
        engine.authorizeSessionAction(root, {
          rpc: "dispatch",
          command: Command.cases.Interrupt.make({ sessionId: outsider }),
        })
      );

      const model = yield* waitFor((m) => m.sessions.get(root)?.pending.size === 1);
      expect([...model.sessions.get(root)!.pending.values()][0]!.grant?.rememberable).toBe(false);
      yield* allow(root, false);
      yield* Fiber.join(sending);
      expect((yield* store.model).sessions.get(root)?.session.grant).not.toContain("turn");
    })
  ));

test("a Share published while session_control waits for approval blocks the commit, not owner control", () =>
  run(
    Effect.gen(function* () {
      const { engine, store, start, allow } = yield* setup;
      const target = SessionId.make("private-target");
      yield* start(target);
      yield* waitFor((m) => m.sessions.get(target)?.session.state === "working");
      const { expose, publish } = privacyRecords(store);
      yield* expose(target);
      const commandId = cid();
      const control = sessionControl(store, engine);

      const stopping = yield* Effect.forkChild(
        Effect.result(control(root, { verb: "stop", sessionId: target }, commandId))
      );

      yield* waitFor(
        (model) => model.sessions.get(root)?.pending.size === 1,
        undefined,
        "the control Grant"
      );
      expect(yield* publish(ShareTarget.cases.Session.make({ sessionId: root }))).toBe(true);
      yield* allow(root, false);

      const refused = yield* Fiber.join(stopping);
      expect(Result.isFailure(refused)).toBe(true);
      expect(yield* store.hasCommandReceipt(commandId)).toBe(false);
      expect((yield* store.model).sessions.get(target)?.session.state).toBe("working");

      const send = yield* Effect.result(
        control(root, { verb: "send", sessionId: target, prompt: "Review the outline" })
      );

      expect(Result.isFailure(send)).toBe(true);
      expect((yield* store.model).sessions.get(root)?.pending.size).toBe(0);

      yield* engine.dispatch({
        commandId: cid(),
        deviceLabel: "Owner",
        command: Command.cases.Interrupt.make({ sessionId: target }),
      });

      const interruptedAt = (yield* store.model).sessions.get(target)?.turns[0]
        ?.interruptRequestedAt;

      expect(Predicate.isString(interruptedAt)).toBe(true);
    })
  ));

test("a receipt cannot replay a session action after the target and caller change privacy", () =>
  run(
    Effect.gen(function* () {
      const { engine, store, start } = yield* setup;
      const target = SessionId.make("receipt-target");
      yield* start(target);
      yield* waitFor((m) => m.sessions.get(target)?.session.state === "working");
      const commandId = cid();

      const send = engine.dispatch({
        commandId,
        command: Command.cases.Interrupt.make({ sessionId: target }),
        agentSessionId: root,
        agentAuthorized: true,
        deviceLabel: "Session tools",
      });

      yield* send;
      expect(yield* store.hasCommandReceipt(commandId)).toBe(true);

      const { expose, publish } = privacyRecords(store);
      yield* expose(target);
      expect(yield* publish(ShareTarget.cases.Session.make({ sessionId: root }))).toBe(true);
      const engineRetry = yield* Effect.result(send);

      const mcpRetry = yield* Effect.result(
        sessionControl(store, engine)(root, { verb: "stop", sessionId: target }, commandId)
      );

      expect(Result.isFailure(engineRetry)).toBe(true);
      expect(Result.isFailure(mcpRetry)).toBe(true);
    })
  ));

const idleRecipient = Effect.fnUntraced(function* (id: SessionId, starter: Starter) {
  const store = yield* EventStore;
  const own = (yield* store.model).sessions.get(root)!.session;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.SessionCreated.make({
          starter,
          session: patchSession(own, { id, starter, state: "idle", turnCount: 0 }),
        }),
      ]),
  });
});

test.each(["private", "previously shared", "restricted Starter"] as const)(
  "attributed send commits only to a private recipient: %s",
  (kind) =>
    run(
      Effect.gen(function* () {
        const { engine, store, allow } = yield* setup;
        const recipient = SessionId.make("recipient");
        const target = ShareTarget.cases.Session.make({ sessionId: recipient });
        yield* idleRecipient(
          recipient,
          kind === "restricted Starter"
            ? Starter.cases.Extension.make({ pairingId: PairingId.make("external") })
            : Starter.cases.User.make({})
        );
        const { expose, publish } = privacyRecords(store);
        yield* expose(root);
        const control = sessionControl(store, engine);
        const id = cid();
        const prompt = "Review the outline";
        const send = control(root, { verb: "send", sessionId: recipient, prompt }, id);
        const pending = yield* Effect.forkChild(Effect.result(send));
        yield* waitFor((model) => model.sessions.get(root)?.pending.size === 1);

        if (kind === "previously shared") expect(yield* publish(target, "revoked")).toBe(true);
        yield* allow(root, false);
        const result = yield* Fiber.join(pending);

        const turns = yield* store.readTurns({
          sessionId: recipient,
          beforeIndex: null,
          limit: null,
        });

        if (kind === "private") {
          expect(Result.isSuccess(result)).toBe(true);
          expect(turns.map((turn) => turn.prompt)).toEqual([prompt]);
          expect(yield* publish(target)).toBe(false);
          expect(yield* send).toContain("already accepted");
        } else {
          expect(Result.isFailure(result) && result.failure).toBeInstanceOf(NotFound);
          expect(turns).toHaveLength(0);
          expect(store.memoryPrivacy.exposed(recipient)).toBe(false);
          expect(yield* store.hasCommandReceipt(id)).toBe(false);
        }
      })
    )
);

const attachment = new Attachment({
  id: AttachmentId.make("att-outline"),
  name: "outline.png",
  mimeType: "image/png",
  size: 10,
  hostPath: "/staging/outline.png",
  width: 4,
  height: 3,
});

const original = "Review the outline";

const replacement = "Review the updated outline";

const queuedId = TurnId.make("queued-outline");

const controlKinds = ["Steer", "Attachment-only Steer", "EditQueuedTurn"] as const;

type ControlKind = (typeof controlKinds)[number];

const prepareControl = Effect.fnUntraced(function* (kind: ControlKind, sessionId: SessionId) {
  if (kind !== "EditQueuedTurn")
    return Command.cases.Steer.make({
      sessionId,
      text: kind === "Steer" ? replacement : "",
      attachments: kind === "Steer" ? [] : [attachment.id],
    });

  // Seed the queue at the EventStore boundary to test its edit independently of enqueue admission.
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.TurnQueued.make({
          turn: new QueuedTurn({
            id: queuedId,
            sessionId,
            prompt: original,
            attachments: [],
            actor: Actor.cases.Client.make({}),
            queuedAt: "2026-01-01T00:00:00.000Z",
          }),
        }),
      ]),
  });

  return Command.cases.EditQueuedTurn.make({ sessionId, turnId: queuedId, prompt: replacement });
});

const promptControlCase = (
  kind: ControlKind,
  program: (
    fixture: Effect.Success<typeof setup> & {
      readonly command: Effect.Success<ReturnType<typeof prepareControl>>;
      readonly harness: FakeHarnessSession;
    }
  ) => Effect.Effect<void, unknown, EventStore>
) => {
  const fakes = makeFakes();
  fakes.attachments.set(attachment.id, attachment);
  const driver = makeFakeDriver("codex", { steer: true });

  return run(
    Effect.gen(function* () {
      const fixture = yield* setup;
      const recipient = SessionId.make("control-recipient");
      yield* fixture.start(recipient);
      yield* waitUntil(() => driver.latest(recipient)?.turns.length === 1);
      const command = yield* prepareControl(kind, recipient);

      return yield* program({ ...fixture, command, harness: driver.latest(recipient)! });
    }),
    driver,
    fakes
  );
};

const orderedControls = controlKinds.flatMap((kind) =>
  (["delivery first", "Share first"] as const).map((order) => [kind, order] as const)
);

test.each(orderedControls)("%s orders recipient admission with publication: %s", (kind, order) =>
  promptControlCase(kind, ({ engine, store, command, allow, harness }) =>
    Effect.gen(function* () {
      const recipient = command.sessionId;
      const target = ShareTarget.cases.Session.make({ sessionId: recipient });
      const { expose, publish } = privacyRecords(store);
      yield* expose(root);
      const commandId = cid();
      const request = { commandId, command, agentSessionId: root, deviceLabel: "Test" };
      const pending = yield* Effect.forkChild(Effect.result(engine.dispatch(request)));
      yield* waitFor((model) => model.sessions.get(root)?.pending.size === 1);
      expect(yield* store.hasCommandReceipt(commandId)).toBe(false);

      if (order === "Share first") expect(yield* publish(target, "revoked")).toBe(true);
      yield* allow(root, false);
      const outcome = yield* Fiber.join(pending);

      if (order === "Share first") {
        expect(Result.isFailure(outcome) && outcome.failure).toBeInstanceOf(NotFound);
        expect(yield* store.hasCommandReceipt(commandId)).toBe(false);
        expect(store.memoryPrivacy.exposed(recipient)).toBe(false);
        expect((yield* store.model).sessions.get(recipient)?.queue?.[0]?.prompt).toBe(
          Predicate.isTagged(command, "EditQueuedTurn") ? original : undefined
        );
        expect(harness.steers).toEqual([]);
        yield* engine.dispatch({ commandId: cid(), command, deviceLabel: "Owner" });
      } else {
        const ack = Result.getOrThrow(outcome);
        expect(yield* store.hasCommandReceipt(commandId)).toBe(true);
        expect(store.memoryPrivacy.exposed(recipient)).toBe(true);
        expect(yield* publish(target)).toBe(false);
        expect(yield* engine.dispatch({ ...request, agentAuthorized: true })).toEqual(ack);
      }

      if (Predicate.isTagged(command, "EditQueuedTurn")) {
        expect((yield* store.model).sessions.get(recipient)?.queue?.[0]?.prompt).toBe(replacement);
      } else {
        yield* waitUntil(() => harness.steers.length > 0);
        expect(harness.steers).toEqual([command.text]);
        expect(harness.steerAttachments).toEqual([kind === "Steer" ? [] : [attachment]]);
      }
    })
  )
);

test.each([...controlKinds])("ordinary local %s preserves Share eligibility", (kind) =>
  promptControlCase(kind, ({ engine, store, command, allow, harness }) =>
    Effect.gen(function* () {
      const { publish } = privacyRecords(store);
      const target = ShareTarget.cases.Session.make({ sessionId: command.sessionId });

      const pending = yield* Effect.forkChild(
        engine.dispatch({
          commandId: cid(),
          command,
          agentSessionId: root,
          deviceLabel: "Test",
        })
      );

      yield* allow(root, false);
      yield* Fiber.join(pending);

      if (Predicate.isTagged(command, "EditQueuedTurn")) {
        expect((yield* store.model).sessions.get(command.sessionId)?.queue?.[0]?.prompt).toBe(
          replacement
        );
      } else {
        yield* waitUntil(() => harness.steers.length > 0);
        expect(harness.steers).toEqual([command.text]);
        expect(harness.steerAttachments).toEqual([kind === "Steer" ? [] : [attachment]]);
      }

      expect(yield* publish(target)).toBe(true);
    })
  )
);

test("same-session queue edits keep their Grant and an unchanged cross-session edit does not deliver content", () =>
  promptControlCase("EditQueuedTurn", ({ engine, store, command, allow }) =>
    Effect.gen(function* () {
      const ownEdit = yield* prepareControl("EditQueuedTurn", root);
      const { expose, publish } = privacyRecords(store);
      yield* expose(root);

      const own = yield* Effect.forkChild(
        engine.dispatch({
          commandId: cid(),
          command: ownEdit,
          agentSessionId: root,
          deviceLabel: "Test",
        })
      );

      yield* allow(root, true);
      yield* Fiber.join(own);
      const updated = (yield* store.model).sessions.get(root);
      expect(updated?.queue?.[0]?.prompt).toBe(replacement);
      expect(updated?.session.grant).toContain("turn");

      const target = ShareTarget.cases.Session.make({ sessionId: command.sessionId });
      expect(yield* publish(target)).toBe(true);

      const noop = yield* Effect.forkChild(
        engine.dispatch({
          commandId: cid(),
          agentSessionId: root,
          deviceLabel: "Test",
          command: Command.cases.EditQueuedTurn.make({
            sessionId: command.sessionId,
            turnId: queuedId,
            prompt: original,
          }),
        })
      );

      yield* allow(root, false);
      expect((yield* Fiber.join(noop)).sequence).toBeNull();
      expect(store.memoryPrivacy.exposed(command.sessionId)).toBe(false);
    })
  ));

test("a protected start checks the prospective child before publishing it or its first Turn", () =>
  run(
    Effect.gen(function* () {
      const { store, engine, allow } = yield* setup;
      const { expose, publish } = privacyRecords(store);
      yield* expose(root);
      const control = sessionControl(store, engine);
      const child = SessionId.make("private-child");
      const id = cid();

      const start = control(
        root,
        { verb: "start", sessionId: child, prompt: "Review the outline" },
        id
      );

      const pending = yield* Effect.forkChild(start);
      yield* allow(root, true);
      yield* Fiber.join(pending);
      expect(yield* publish(ShareTarget.cases.Session.make({ sessionId: child }))).toBe(false);
      expect(yield* start).toContain("already started");
      const shared = SessionId.make("shared-child");
      expect(yield* publish(ShareTarget.cases.Session.make({ sessionId: shared }))).toBe(true);
      const denied = cid();

      const result = yield* Effect.result(
        control(root, { verb: "start", sessionId: shared, prompt: "Review the outline" }, denied)
      );

      expect(Result.isFailure(result) && result.failure).toBeInstanceOf(NotFound);
      expect((yield* store.model).sessions.has(shared)).toBe(false);
      expect(yield* store.hasCommandReceipt(denied)).toBe(false);
      expect(
        yield* store.readEvents({
          sessionId: shared,
          after: 0,
          upTo: (yield* store.model).sequence,
        })
      ).toHaveLength(0);
    })
  ));

test("session authority cannot approve its own request", () =>
  run(
    Effect.gen(function* () {
      const { engine } = yield* setup;

      const result = yield* Effect.result(
        engine.authorizeSessionAction(root, {
          rpc: "dispatch",
          command: Command.cases.RespondToApproval.make({
            sessionId: root,
            requestId: RequestId.make("request"),
            decision: ApprovalDecision.cases.Allow.make({ remember: true }),
          }),
        })
      );

      expect(Result.isFailure(result) && result.failure.message).toContain("Only the user");
    })
  ));

test("concurrent starts serialize against the remaining slot", () =>
  run(
    Effect.gen(function* () {
      const { start, allow, store } = yield* setup;
      const first = yield* Effect.forkChild(start(SessionId.make("first"), root));
      yield* allow(root, true);
      yield* Fiber.join(first);

      for (let i = 0; i < 3; i++) yield* start(SessionId.make(`existing-${i}`), root);

      const outcomes = yield* Effect.forEach(
        ["race-a", "race-b"],
        (name) => Effect.result(start(SessionId.make(name), root)),
        { concurrency: 2 }
      );

      expect(outcomes.filter(Result.isSuccess)).toHaveLength(1);
      const [refused] = outcomes.filter(Result.isFailure);
      expect(
        refused !== undefined && "reason" in refused.failure && refused.failure.reason
      ).toContain("start budget");
      expect((yield* store.model).sessions.size).toBe(6);
    })
  ));

test("a remembered settings Grant cannot change authority or provide secrets", () =>
  run(
    Effect.gen(function* () {
      const { engine, allow } = yield* setup;

      const first = yield* Effect.forkChild(
        engine.authorizeSessionAction(root, { rpc: "settings.set", settingKey: "visuals.level" })
      );

      yield* allow(root, true);
      yield* Fiber.join(first);
      yield* engine.authorizeSessionAction(root, {
        rpc: "settings.set",
        settingKey: "sessions.defaults.codex.model",
      });

      for (const action of [
        { rpc: "settings.set", settingKey: "sessions.startLimit" },
        { rpc: "settings.set", settingKey: "sessions.defaults" },
        { rpc: "settings.set", settingKey: "sessions.defaults.codex.permissionMode" },
        { rpc: "secret.provide" },
      ]) {
        const result = yield* Effect.result(engine.authorizeSessionAction(root, action));
        expect(Result.isFailure(result) && result.failure.message).toContain("Only the user");
      }
    })
  ));

test("no Grant lets a session raise a permission mode or change sessions outside its chain", () =>
  run(
    Effect.gen(function* () {
      const { engine, store, start, allow } = yield* setup;
      const other = SessionId.make("other");
      yield* start(other);

      const first = yield* Effect.forkChild(
        engine.authorizeSessionAction(root, {
          rpc: "dispatch",
          command: Command.cases.SetModel.make({ sessionId: root, model: null, effort: null }),
        })
      );

      yield* allow(root, true);
      yield* Fiber.join(first);
      const workspaceId = (yield* store.model).sessions.get(root)!.session.workspaceId;

      const refused = [
        Command.cases.SetPermissionMode.make({ sessionId: root, permissionMode: "full-access" }),
        Command.cases.SetPermissionMode.make({ sessionId: other, permissionMode: "plan" }),
        Command.cases.SetModel.make({ sessionId: other, model: null, effort: null }),
        Command.cases.StartSession.make({
          sessionId: SessionId.make("escalated"),
          workspaceId,
          harness: "codex",
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "auto",
          model: null,
          effort: null,
          prompt: "Work",
          attachments: [],
        }),
      ];

      for (const command of refused) {
        const result = yield* Effect.result(
          engine.authorizeSessionAction(root, { rpc: "dispatch", command })
        );

        expect(Result.isFailure(result) && result.failure.message).toMatch(
          /only the user can give|only itself and the sessions in its Starter chain/
        );
      }

      expect((yield* store.model).sessions.get(root)!.pending.size).toBe(0);
      yield* engine.authorizeSessionAction(root, {
        rpc: "dispatch",
        command: Command.cases.SetPermissionMode.make({ sessionId: root, permissionMode: "plan" }),
      });
    })
  ));

test("abandoning a Grant Approval withdraws it without starting the session", () =>
  run(
    Effect.gen(function* () {
      const { start, store } = yield* setup;
      const pending = yield* Effect.forkChild(start(SessionId.make("abandoned"), root));
      yield* waitFor((m) => m.sessions.get(root)?.pending.size === 1);
      yield* Fiber.interrupt(pending);
      const model = yield* store.model;
      expect(model.sessions.get(root)?.pending.size).toBe(0);
      expect(model.sessions.has(SessionId.make("abandoned"))).toBe(false);
    })
  ));

test("session and Workspace Grants, Starter, inherited privacy and both limits survive reopening the store", async () => {
  const filename = join(tempDir(), "grants.sqlite");
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, allow, engine, store } = yield* setup;
      yield* privacyRecords(store).expose(root);
      const pending = yield* Effect.forkChild(start(SessionId.make("persisted-child"), root));
      yield* allow(root, true);
      yield* Fiber.join(pending);

      const settings = yield* Effect.forkChild(
        engine.authorizeSessionAction(root, { rpc: "settings.set", settingKey: "visuals.level" })
      );

      yield* allow(root, true, "workspace");
      yield* Fiber.join(settings);
      yield* engine.setSessionStartLimit(null, 8);
      yield* engine.setSessionStartLimit(root, 9);
    }).pipe(
      Effect.provide(
        engineLayer({ filename, fakes: makeFakes(), drivers: [makeFakeDriver("codex")] })
      )
    )
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const model = yield* store.model;
      expect(model.sessions.get(root)?.session.grant).toContain("start");
      expect([...model.workspaces.values()][0]?.sessionGrant).toContain("settings");
      expect(model.sessionStartLimit).toBe(8);
      expect(model.sessions.get(root)?.session.startLimit).toBe(9);
      expect(model.sessions.get(SessionId.make("persisted-child"))?.session.starter).toEqual(
        Starter.cases.AgentSession.make({ sessionId: root })
      );
      expect(store.memoryPrivacy.exposed(root)).toBe(true);
      expect(store.memoryPrivacy.exposed(SessionId.make("persisted-child"))).toBe(true);
    }).pipe(Effect.provide(EventStore.layerSqlite(filename)))
  );
});

test("the generated sessions tool starts on the caller's Host with Host session defaults after approval", () =>
  run(
    Effect.gen(function* () {
      const { store, engine, allow } = yield* setup;

      const settingsPath = join(tempDir(), "host-settings.json");
      hostSettings(settingsPath).set("sessions.defaults", {
        codex: { model: "host-model", effort: "high", permissionMode: "plan" },
      });

      const tool = sessionControlTool(root, {
        ...sessionTools(store),
        control: sessionControl(
          store,
          engine,
          hostSessionDefaultsAt(() => settingsPath)
        ),
      });

      const refused = yield* Effect.promise(() =>
        tool.call({ verb: "start", prompt: "Work", host: "other-host" })
      );

      expect(refused.isError).toBe(true);

      const starting = yield* Effect.forkChild(
        Effect.promise(() => tool.call({ verb: "start", prompt: "Lead the next part" }))
      );

      yield* allow(root, false);
      const result = yield* Fiber.join(starting);
      expect(result.isError).not.toBe(true);
      const model = yield* store.model;

      const child = [...model.sessions.values()].find(
        (record) => record.session.id !== root
      )!.session;

      expect({
        workspace: child.workspaceId,
        harness: child.harness,
        model: child.model,
        effort: child.effort,
        mode: child.permissionMode,
      }).toEqual({
        workspace: model.sessions.get(root)!.session.workspaceId,
        harness: "codex",
        model: "host-model",
        effort: "high",
        mode: "plan",
      });
    })
  ));

test("a sessions tool cancellation withdraws its Grant Approval", () =>
  run(
    Effect.gen(function* () {
      const { store, engine } = yield* setup;

      const tool = sessionControlTool(root, {
        ...sessionTools(store),
        control: sessionControl(store, engine),
      });

      const controller = new AbortController();

      const call = tool
        .call({ verb: "start", prompt: "This call is abandoned" }, controller.signal)
        .catch(() => null);

      yield* waitFor((m) => m.sessions.get(root)?.pending.size === 1);
      controller.abort();
      yield* Effect.promise(() => call);
      const model = yield* store.model;
      expect(model.sessions.get(root)?.pending.size).toBe(0);
      expect(model.sessions.size).toBe(1);
    })
  ));

test("old SessionCreated events decode with the user Starter and read/comment Grant", () => {
  const decoded = EventJson.decode(`{
    "_tag": "SessionCreated",
    "session": {
      "id": "legacy-session", "workspaceId": "legacy-workspace", "harness": "codex",
      "title": "Old session", "cwd": "/repo", "worktreeId": null, "state": "idle",
      "permissionMode": "supervised", "model": null, "parentSessionId": null,
      "forkedFromTurnId": null, "harnessCursor": null, "turnCount": 0, "lastError": null,
      "createdAt": "2026-01-01T00:00:00.000Z", "updatedAt": "2026-01-01T00:00:00.000Z"
    }
  }`);

  if (!Predicate.isTagged(decoded, "SessionCreated")) throw new Error("wrong event");
  expect(decoded.starter).toEqual(Starter.cases.User.make({}));
  expect(decoded.session.starter).toEqual(Starter.cases.User.make({}));
  expect(decoded.session.grant).toEqual(["read", "comment"]);
});
