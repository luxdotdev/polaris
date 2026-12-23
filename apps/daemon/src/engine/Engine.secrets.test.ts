import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import {
  Actor,
  ApprovalDecision,
  ApprovalQuestion,
  BackgroundTask,
  Command,
  DomainEvent,
  PersonId,
  QuestionOption,
  RequestId,
  SessionId,
  SessionPlacement,
  SubagentId,
  ShareId,
  type TurnId,
  TurnItem,
} from "@polaris/protocol";
import {
  Clock,
  Duration,
  Effect,
  Fiber,
  Latch,
  type Layer,
  Option,
  Predicate,
  Redacted,
  type Schema,
  type Scope,
  Stream,
} from "effect";
import { committedEvent } from "../constellation/events.testing.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { polarisHome } from "../paths.ts";
import { EventStore } from "../store/EventStore.ts";
import { SHELL_OUTPUT_LIMIT } from "./shellRun.ts";
import { Engine, SecretOutcome, type SecretRequestInput } from "./Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

type Env = Engine | EventStore;

const VALUE = "tskey-auth-k3y-never-logged";

/** A path as one shell word: unquoted, bash would eat a Windows path's backslashes. */
const shellPath = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;

const complete = (turnId: TurnId) =>
  HarnessEvent.TurnEnded({ turnId, status: "completed", error: null });

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "test" })
  );

const setup = (driver = makeFakeDriver("codex")) => {
  const filename = join(tempDir(), "state.sqlite");

  return {
    driver,
    filename,
    layer: engineLayer({ filename, fakes: makeFakes(), drivers: [driver] }),
  };
};

const run = <A, E>(layer: Layer.Layer<Env>, program: Effect.Effect<A, E, Env | Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(layer)));

const startWorking = (sessionId: SessionId, harness: "codex" | "claude" = "codex") =>
  Effect.gen(function* () {
    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
    const model = yield* waitFor((m) => m.workspaces.size > 0);
    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId,
        workspaceId: [...model.workspaces.values()][0]!.id,
        harness,
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "go",
        attachments: [],
      })
    );
    yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "working");
  });

type Driver = ReturnType<typeof makeFakeDriver>;

const ASKED = { label: "Tailscale key", reason: "For test VMs" };

/** Reports a running `request_secret` call, as a Harness does before its MCP call arrives. */
const running = (
  driver: Driver,
  sessionId: SessionId,
  id: string,
  input: Schema.Json = ASKED,
  subagentId: SubagentId | null = null,
  name = "polaris.request_secret"
) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* waitUntil(() => driver.latest(sessionId)?.turns.length === 1);
      const harness = driver.latest(sessionId)!;
      const store = yield* EventStore;
      const live = yield* store.subscribe({ sessionId });

      const item = TurnItem.cases.ToolCall.make({
        id,
        startedAt: null,
        name,
        input,
        output: null,
        status: "running",
      });

      const turnId = harness.turns[0]!.turnId;

      harness.emit(
        subagentId === null
          ? HarnessEvent.ItemUpdated({ turnId, item })
          : HarnessEvent.ItemUpdated({ turnId, item, subagentId })
      );
      yield* live.pipe(
        Stream.filter((item) => Predicate.isTagged(item, "ItemProgress") && item.item.id === id),
        Stream.runHead,
        Effect.map(Option.getOrThrow)
      );
    })
  );

/** Starts a Secret Request in the background; resolves with it once it is pending. */
const askFor = (
  sessionId: SessionId,
  asked: Partial<SecretRequestInput["call"]>,
  timeoutMs = 60_000,
  clock?: Clock.Clock
) =>
  Effect.gen(function* () {
    const engine = yield* Engine;
    const store = yield* EventStore;
    const before = (yield* store.model).sessions.get(sessionId)?.pending ?? new Map();

    const request = engine.requestSecret(sessionId, {
      ...ASKED,
      placeholder: null,
      timeoutMs,
      call: { id: null, arguments: ASKED, caller: null, ...asked },
    });

    const fiber = yield* (
      clock === undefined ? request : request.pipe(Effect.provideService(Clock.Clock, clock))
    ).pipe(Effect.forkScoped);

    const newRequest = (model: Effect.Success<typeof store.model>) =>
      [...(model.sessions.get(sessionId)?.pending.values() ?? [])].find(
        (entry) => entry.kind === "secret" && !before.has(entry.id)
      );

    const model = yield* waitFor((m) => newRequest(m) !== undefined);
    const pending = newRequest(model)!;

    return { fiber, requestId: pending.id, request: pending };
  });

const ask = (driver: Driver, sessionId: SessionId, timeoutMs = 60_000, clock?: Clock.Clock) =>
  running(driver, sessionId, `call-${crypto.randomUUID()}`).pipe(
    Effect.andThen(askFor(sessionId, {}, timeoutMs, clock))
  );

/** Only the request fiber sees this clock; advance its chosen sleep by opening the gate. */
const holdSleep = (millis: number) => {
  const live = Effect.runSync(Clock.Clock);
  const armed = Latch.makeUnsafe(false);
  const elapsed = Latch.makeUnsafe(false);

  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => live.currentTimeMillisUnsafe(),
    currentTimeMillis: live.currentTimeMillis,
    currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
    currentTimeNanos: live.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: live.monotonicTimeNanos,
    sleep: (d) =>
      Duration.toMillis(d) === millis
        ? armed.open.pipe(Effect.andThen(elapsed.await))
        : live.sleep(d),
  };

  return { clock, armed: armed.await, advance: elapsed.open };
};

const respond = (sessionId: SessionId, requestId: RequestId, decision: ApprovalDecision) =>
  dispatch(Command.cases.RespondToApproval.make({ sessionId, requestId, decision }));

const save = Effect.fnUntraced(function* (driver: Driver, sessionId: SessionId) {
  yield* startWorking(sessionId, driver.driver.kind === "claude" ? "claude" : "codex");
  const { fiber, requestId } = yield* ask(driver, sessionId);
  yield* (yield* Engine).provideSecret(sessionId, requestId, Redacted.make(VALUE), "Mac");
  const outcome = yield* Fiber.join(fiber);

  if (!Predicate.isTagged(outcome, "Saved")) throw new Error("Expected the secret to be saved");

  return outcome.file;
});

const loggedPayloads = (filename: string) => {
  const db = new Database(filename, { readonly: true });

  try {
    return db
      .query<{ payload: string }, []>("SELECT payload FROM events")
      .all()
      .map((row) => row.payload)
      .join("\n");
  } finally {
    db.close();
  }
};

describe("Secret Requests", () => {
  test("a provided secret lands in a file the agent is told about, and never in the log", async () => {
    const { layer, filename, driver } = setup();
    const S = SessionId.make("secret-saved");

    const outcome = await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking(S);
        const { fiber, requestId } = yield* ask(driver, S);
        expect((yield* waitFor(() => true)).sessions.get(S)?.session.state).toBe("needs-you");

        yield* (yield* Engine).provideSecret(S, requestId, Redacted.make(VALUE), "Mac");

        return yield* Fiber.join(fiber);
      })
    );

    const file = Predicate.isTagged(outcome, "Saved") ? outcome.file : "";
    expect(readFileSync(file, "utf8")).toBe(VALUE);
    expect(loggedPayloads(filename)).not.toContain(VALUE);
  });

  test("a Harness's Subagent, task, title, reply and question text never log a live secret (V-289)", async () => {
    const { layer, filename, driver } = setup();
    const S = SessionId.make("secret-harness-text");

    await run(
      layer,
      Effect.gen(function* () {
        yield* save(driver, S);

        const harness = driver.latest(S)!;
        const turnId = harness.turns[0]!.turnId;
        const subagentId = SubagentId.make("sub-1");
        const said = `the key is ${VALUE}`;

        harness.emit(
          HarnessEvent.SubagentStarted({
            turnId,
            subagentId,
            parentItemId: null,
            title: said,
            agent: null,
            model: null,
          })
        );
        harness.emit(HarnessEvent.SubagentEnded({ subagentId, status: "completed", report: said }));
        harness.emit(
          HarnessEvent.BackgroundTasksChanged({
            tasks: [new BackgroundTask({ id: "b1", kind: "command", description: said })],
          })
        );
        harness.emit(HarnessEvent.TitleSuggested({ title: said }));
        harness.emit(
          HarnessEvent.ApprovalRequested({
            turnId,
            requestId: RequestId.make("q-1"),
            kind: "question",
            title: "Pick",
            detail: null,
            options: [],
            questions: [
              new ApprovalQuestion({
                header: said,
                question: said,
                options: [new QuestionOption({ label: "Yes", description: said })],
                multiSelect: false,
              }),
            ],
          })
        );

        const asked = yield* waitFor(
          (m) => m.sessions.get(S)?.pending.has(RequestId.make("q-1")) === true
        );

        expect(asked.sessions.get(S)?.pending.get(RequestId.make("q-1"))?.questions).toMatchObject([
          {
            header: "the key is [secret]",
            question: "the key is [secret]",
            options: [{ description: "the key is [secret]" }],
          },
        ]);
        harness.emit(complete(turnId));
        harness.emit(HarnessEvent.ReplySuggested({ turnId, text: said }));
        const after = yield* waitFor((m) => m.sessions.get(S)?.session.suggestedReply != null);
        expect(after.sessions.get(S)?.session).toMatchObject({
          title: "the key is [secret]",
          suggestedReply: { text: "the key is [secret]" },
          backgroundTasks: [{ id: "b1", description: "the key is [secret]" }],
        });

        const events = yield* (yield* EventStore).readEvents({
          after: 0,
          upTo: after.sequence,
          sessionId: S,
        });

        expect(
          events.map(({ event }) => event).find(DomainEvent.guards.SubagentStarted)
        ).toMatchObject({
          subagent: { id: subagentId, title: "the key is [secret]" },
        });
        expect(
          events.map(({ event }) => event).find(DomainEvent.guards.SubagentEnded)
        ).toMatchObject({
          subagent: { id: subagentId, report: "the key is [secret]" },
        });
      })
    );

    expect(loggedPayloads(filename)).not.toContain(VALUE);
  });

  test("a Harness that exits with a live secret in its error never logs it", async () => {
    const { layer, filename, driver } = setup();
    const S = SessionId.make("secret-harness-exit");

    await run(
      layer,
      Effect.gen(function* () {
        yield* save(driver, S);

        driver.latest(S)!.emit(HarnessEvent.Exited({ error: `crashed with ${VALUE}` }));
        yield* waitFor((m) => m.sessions.get(S)?.session.lastError === "crashed with [secret]");
      })
    );

    expect(loggedPayloads(filename)).not.toContain(VALUE);
  });

  test("a user's shell command Turn never logs a live secret it prints (V-292)", async () => {
    const { layer, filename, driver } = setup(makeFakeDriver("claude", { shellCommand: true }));
    const S = SessionId.make("secret-shell-turn");

    await run(
      layer,
      Effect.gen(function* () {
        const file = yield* save(driver, S);
        const harness = driver.latest(S)!;
        harness.emit(complete(harness.turns[0]!.turnId));
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");

        const shell = yield* committedEvent(
          (event) =>
            DomainEvent.guards.TurnItemCompleted(event) &&
            event.sessionId === S &&
            TurnItem.guards.CommandExecution(event.item) &&
            event.item.origin === "user"
        );

        yield* dispatch(
          Command.cases.RunShellCommand.make({ sessionId: S, command: `cat ${shellPath(file)}` })
        );
        expect(yield* shell).toMatchObject({ item: { output: "[secret]", exitCode: 0 } });
      })
    );

    expect(loggedPayloads(filename)).not.toContain(VALUE);
  });

  test("a user's shell command never streams part of a live secret, also when the cap cuts inside it (V-304)", async () => {
    const { layer, filename, driver } = setup(makeFakeDriver("claude", { shellCommand: true }));
    const S = SessionId.make("secret-shell-progress");
    const shown: string[] = [];
    const prefix = VALUE.slice(0, 12);
    const gateDir = tempDir();
    const gate = join(gateDir, "write-rest");

    const userItems = () => loggedPayloads(filename).split('"origin":"user"').length - 1;

    await run(
      layer,
      Effect.gen(function* () {
        const file = yield* save(driver, S);
        const harness = driver.latest(S)!;
        harness.emit(complete(harness.turns[0]!.turnId));
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");

        const live = yield* (yield* EventStore).subscribe({ sessionId: S });
        yield* Stream.runForEach(live, (item) =>
          Effect.sync(() => {
            if (
              Predicate.isTagged(item, "ItemProgress") &&
              TurnItem.guards.CommandExecution(item.item)
            )
              shown.push(item.item.output);
          })
        ).pipe(Effect.forkScoped);

        // Hold the second write until the first has shown; Git Bash can fail to fork a `sleep` here.
        yield* dispatch(
          Command.cases.RunShellCommand.make({
            sessionId: S,
            command: `printf 'split:%s' ${prefix}; while [ -d ${shellPath(gateDir)} ] && [ ! -e ${shellPath(gate)} ]; do :; done; printf %s ${VALUE.slice(12)}`,
          })
        );
        yield* waitUntil(() => shown.some((output) => output.startsWith("split:")));
        expect(shown.find((output) => output.startsWith("split:"))).toBe("split:");
        writeFileSync(gate, "");
        yield* waitUntil(() => userItems() === 1 && harness.turns.length === 2, 10_000);
        expect(loggedPayloads(filename)).toContain('"output":"split:[secret]"');
        harness.emit(complete(harness.turns[1]!.turnId));
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");

        // Output cut at the cap 10 characters into the secret.
        yield* dispatch(
          Command.cases.RunShellCommand.make({
            sessionId: S,
            command: `head -c ${SHELL_OUTPUT_LIMIT * 2 - 10} /dev/zero | tr '\\0' B; cat ${shellPath(file)}`,
          })
        );
        yield* waitUntil(() => userItems() === 2 && harness.turns.length === 3, 10_000);
        harness.emit(complete(harness.turns[2]!.turnId));
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");

        // Interrupted after printing part of the secret.
        yield* dispatch(
          Command.cases.RunShellCommand.make({
            sessionId: S,
            command: `printf 'interrupted:%s' ${prefix}; while [ -e ${shellPath(gate)} ]; do :; done`,
          })
        );
        yield* waitUntil(() => shown.some((output) => output.startsWith("interrupted:")));
        expect(shown.find((output) => output.startsWith("interrupted:"))).toBe("interrupted:");
        yield* dispatch(Command.cases.Interrupt.make({ sessionId: S }));
        yield* waitUntil(() => userItems() === 3, 10_000);
      })
    );

    for (const output of shown) expect(output).not.toContain(prefix);

    expect(loggedPayloads(filename)).toMatch(/"output":"B+\[secret\]\\n… \d+ more characters"/);
    expect(loggedPayloads(filename)).not.toMatch(/"output":"[^"]*tskey-auth/);
  }, 30_000);

  test("a decline tells the agent", async () => {
    const { layer, driver } = setup();
    const S = SessionId.make("secret-declined");

    const outcome = await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking(S);
        const { fiber, requestId } = yield* ask(driver, S);
        yield* respond(S, requestId, ApprovalDecision.cases.Deny.make({ reason: null }));

        return yield* Fiber.join(fiber);
      })
    );

    expect(outcome).toEqual(SecretOutcome.Declined());
  });

  test("a declined request stores nothing, even when a value arrives after", async () => {
    const { layer, filename, driver } = setup();
    const S = SessionId.make(`secret-declined-empty-${crypto.randomUUID()}`);

    const late = await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking(S);
        const { fiber, requestId } = yield* ask(driver, S);
        yield* respond(S, requestId, ApprovalDecision.cases.Deny.make({ reason: null }));
        yield* Fiber.join(fiber);

        return yield* (yield* Engine)
          .provideSecret(S, requestId, Redacted.make(VALUE), "Mac")
          .pipe(Effect.flip);
      })
    );

    const dir = join(polarisHome(), "secrets", "sessions", Buffer.from(S).toString("hex"));
    expect(Predicate.isTagged(late, "SecretRejected") && late.reason).toBe("ended");
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
    expect(loggedPayloads(filename)).not.toContain(VALUE);
  });

  test("an unanswered request times out, is withdrawn, and the session goes back to work", async () => {
    const { layer, driver } = setup();
    const S = SessionId.make("secret-timeout");

    const [outcome, state, late] = await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking(S);
        const timer = holdSleep(50);
        const { fiber, requestId } = yield* ask(driver, S, 50, timer.clock);
        yield* timer.armed;
        expect(fiber.pollUnsafe()).toBeUndefined();

        const withdrawn = yield* committedEvent(
          (event) => DomainEvent.guards.ApprovalWithdrawn(event) && event.requestId === requestId
        );

        yield* timer.advance;
        yield* withdrawn;
        const outcome = yield* Fiber.join(fiber);
        const model = yield* (yield* EventStore).model;

        const late = yield* (yield* Engine)
          .provideSecret(S, requestId, Redacted.make(VALUE), "Mac")
          .pipe(Effect.flip);

        return [outcome, model.sessions.get(S)?.session.state, late] as const;
      })
    );

    expect(outcome).toEqual(SecretOutcome.TimedOut());
    expect(state).toBe("working");
    expect(Predicate.isTagged(late, "SecretRejected") && late.reason).toBe("ended");
  });

  test("a Client can't answer a Secret Request with Allow, or claim Provided without a value", async () => {
    const { layer, driver } = setup();
    const S = SessionId.make("secret-refused");

    const [allow, provided, stillPending] = await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking(S);
        const { requestId } = yield* ask(driver, S);

        const allow = yield* respond(
          S,
          requestId,
          ApprovalDecision.cases.Allow.make({ remember: false })
        ).pipe(Effect.flip);

        const provided = yield* respond(
          S,
          requestId,
          ApprovalDecision.cases.Provided.make({})
        ).pipe(Effect.flip);

        const model = yield* (yield* EventStore).model;

        return [allow, provided, model.sessions.get(S)?.pending.has(requestId)] as const;
      })
    );

    expect(Predicate.isTagged(allow, "CommandRejected")).toBe(true);
    expect(Predicate.isTagged(provided, "CommandRejected")).toBe(true);
    expect(stillPending).toBe(true);
  });

  test("a Teammate can't answer a Secret Request, not even to decline it", async () => {
    const { layer, driver } = setup();
    const S = SessionId.make("secret-teammate");

    const teammate = Actor.cases.Teammate.make({
      shareId: ShareId.make("share_1"),
      personId: PersonId.make("p1"),
      name: "The Octocat",
    });

    const [declined, stillPending] = await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking(S);
        const { requestId } = yield* ask(driver, S);

        const declined = yield* Effect.flatMap(Engine, (engine) =>
          engine.dispatch({
            commandId: cid(),
            command: Command.cases.RespondToApproval.make({
              sessionId: S,
              requestId,
              decision: ApprovalDecision.cases.Deny.make({ reason: null }),
            }),
            deviceLabel: "The Octocat",
            actor: teammate,
          })
        ).pipe(Effect.flip);

        const model = yield* (yield* EventStore).model;

        return [declined, model.sessions.get(S)?.pending.has(requestId)] as const;
      })
    );

    expect(declined).toMatchObject({ reason: "a Secret Request is the owner's to answer" });
    expect(stillPending).toBe(true);
  });

  test("the Harness never hears of a Secret Request's answer", async () => {
    const { layer, driver } = setup();
    const S = SessionId.make("secret-harness");

    await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking(S);
        const { fiber, requestId } = yield* ask(driver, S);
        yield* respond(S, requestId, ApprovalDecision.cases.Deny.make({ reason: null }));
        yield* Fiber.join(fiber);
        const harness = driver.latest(S)!;
        const ordinary = RequestId.make("ordinary-approval");
        harness.emit(
          HarnessEvent.ApprovalRequested({
            turnId: harness.turns[0]!.turnId,
            requestId: ordinary,
            kind: "command",
            title: "Run tests",
            detail: null,
            options: [],
          })
        );
        yield* waitFor((model) => model.sessions.get(S)?.pending.has(ordinary) === true);
        const deny = ApprovalDecision.cases.Deny.make({ reason: null });
        yield* respond(S, ordinary, deny);
        yield* waitUntil(() => harness.responses.some(({ requestId }) => requestId === ordinary));
        expect(harness.responses).toEqual([{ requestId: ordinary, decision: deny }]);
      })
    );
  });

  test("a live secret a command prints is redacted before it is recorded", async () => {
    const { layer, driver, filename } = setup();
    const S = SessionId.make("secret-redacted");

    await run(
      layer,
      Effect.gen(function* () {
        yield* save(driver, S);
        const harness = driver.latest(S)!;

        const command = yield* committedEvent(
          (event) =>
            DomainEvent.guards.TurnItemCompleted(event) &&
            event.sessionId === S &&
            event.item.id === "cmd-1"
        );

        harness.emit(
          HarnessEvent.ItemCompleted({
            turnId: harness.turns[0]!.turnId,
            item: TurnItem.cases.CommandExecution.make({
              id: "cmd-1",
              startedAt: null,
              command: "cat key",
              cwd: "/",
              output: `${VALUE}\n`,
              exitCode: 0,
              status: "completed",
            }),
          })
        );
        expect(yield* command).toMatchObject({ item: { output: "[secret]\n" } });
      })
    );

    expect(loggedPayloads(filename)).not.toContain(VALUE);
  });

  test("a Client without approval.secret is never sent a Secret Request", async () => {
    const { layer, driver } = setup();
    const S = SessionId.make("secret-gated");

    const [older, newer] = await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking(S);
        yield* ask(driver, S);
        const engine = yield* Engine;

        const snapshot = (capabilities: ReadonlyArray<"approval.secret">) =>
          engine
            .subscribeSession({ sessionId: S, afterSequence: null, turnLimit: null, capabilities })
            .pipe(
              Stream.take(1),
              Stream.runHead,
              Effect.map((item) => {
                const head = Option.getOrNull(item);

                return Predicate.isTagged(head, "Snapshot") ? head.pendingApprovals.length : -1;
              })
            );

        return [yield* snapshot([]), yield* snapshot(["approval.secret"])] as const;
      })
    );

    expect(older).toBe(0);
    expect(newer).toBe(1);
  });

  test("archiving the session deletes its secrets", async () => {
    const { layer, driver } = setup();
    const S = SessionId.make("secret-archived");

    const file = await run(
      layer,
      Effect.gen(function* () {
        const file = yield* save(driver, S);
        const harness = driver.latest(S)!;
        harness.emit(complete(harness.turns[0]!.turnId));
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
        expect(existsSync(file)).toBe(true);
        yield* dispatch(
          Command.cases.ArchiveSession.make({ sessionId: S, deleteMergedBranch: false })
        );
        yield* waitUntil(() => !existsSync(file));

        return file;
      })
    );

    expect(existsSync(file)).toBe(false);
  });

  describe("a Secret Request names the call that asked (ENG-1141)", () => {
    test("found by its arguments, in any key order; the same arguments twice name each call once", async () => {
      const { layer, driver } = setup();
      const S = SessionId.make("secret-call-arguments");

      const named = await run(
        layer,
        Effect.gen(function* () {
          yield* startWorking(S);
          yield* running(driver, S, "other", { label: "GitHub token", reason: "For gh" });
          yield* running(driver, S, "first", { reason: ASKED.reason, label: ASKED.label });
          yield* running(driver, S, "second", ASKED);
          const one = yield* askFor(S, {});
          const two = yield* askFor(S, {});

          return [one.request.callId, two.request.callId];
        })
      );

      expect(named).toEqual(["first", "second"]);
    });

    test("Claude Code's id names it, and a Subagent's call carries its Subagent", async () => {
      const { layer, driver } = setup();
      const S = SessionId.make("secret-call-id");
      const subagent = SubagentId.make("toolu_agent");

      const request = await run(
        layer,
        Effect.gen(function* () {
          yield* startWorking(S);
          yield* running(driver, S, "toolu_a", ASKED);
          yield* running(driver, S, "toolu_b", ASKED, subagent);

          return (yield* askFor(S, { id: "toolu_b" })).request;
        })
      );

      expect({ callId: request.callId, subagentId: request.subagentId }).toEqual({
        callId: "toolu_b",
        subagentId: subagent,
      });
    });

    test("a call stays taken after its request ends, until its item completes", async () => {
      const { layer, driver } = setup();
      const S = SessionId.make("secret-call-reserved");

      const named = await run(
        layer,
        Effect.gen(function* () {
          yield* startWorking(S);
          yield* running(driver, S, "first");
          const one = yield* askFor(S, {});
          yield* respond(S, one.requestId, ApprovalDecision.cases.Deny.make({ reason: null }));
          yield* Fiber.join(one.fiber);
          yield* running(driver, S, "second");

          return [one.request.callId, (yield* askFor(S, {})).request.callId];
        })
      );

      expect(named).toEqual(["first", "second"]);
    });

    const openCode = (driver: Driver, sessionId: SessionId) =>
      Effect.gen(function* () {
        yield* startWorking(sessionId);
        driver.latest(sessionId)!.emit(HarnessEvent.CursorAssigned({ cursor: "ses_main" }));
        yield* waitFor((m) => m.sessions.get(sessionId)?.session.harnessCursor === "ses_main");
      });

    test.each<[string, string, { callId: string; subagentId: SubagentId | null }]>([
      ["the Turn's own", "ses_main", { callId: "exec-main", subagentId: null }],
      [
        "a Subagent's",
        "ses_child",
        { callId: "exec-child", subagentId: SubagentId.make("ses_child") },
      ],
    ])("OpenCode: %s caller names its running execute call", async (_, caller, expected) => {
      const { layer, driver } = setup();
      const S = SessionId.make(`secret-call-opencode-${caller}`);

      const request = await run(
        layer,
        Effect.gen(function* () {
          yield* openCode(driver, S);
          yield* running(driver, S, "exec-old", { code: "1" }, null, "execute");
          yield* running(driver, S, "exec-main", { code: "2" }, null, "execute");
          yield* running(
            driver,
            S,
            "exec-child",
            { code: "3" },
            SubagentId.make("ses_child"),
            "execute"
          );

          return (yield* askFor(S, { caller })).request;
        })
      );

      expect({ callId: request.callId, subagentId: request.subagentId }).toEqual(expected);
    });

    test("OpenCode: a Subagent asking before its execute call is reported waits for it", async () => {
      const { layer, driver } = setup();
      const S = SessionId.make("secret-call-opencode-late");
      const child = SubagentId.make("ses_child");

      const request = await run(
        layer,
        Effect.gen(function* () {
          yield* openCode(driver, S);
          yield* running(driver, S, "exec-main", { code: "1" }, null, "execute");

          const retry = holdSleep(50);

          const asking = yield* Effect.forkScoped(
            askFor(S, { caller: child }, 60_000, retry.clock)
          );

          yield* retry.armed;
          expect(asking.pollUnsafe()).toBeUndefined();
          yield* running(driver, S, "exec-child", { code: "2" }, child, "execute");
          yield* retry.advance;

          return (yield* Fiber.join(asking)).request;
        })
      );

      expect({ callId: request.callId, subagentId: request.subagentId }).toEqual({
        callId: "exec-child",
        subagentId: child,
      });
    });
  });
});
