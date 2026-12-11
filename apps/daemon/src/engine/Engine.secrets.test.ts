import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import {
  Actor,
  ApprovalDecision,
  ApprovalQuestion,
  BackgroundTask,
  Command,
  PersonId,
  QuestionOption,
  RequestId,
  SessionId,
  SessionPlacement,
  SubagentId,
  ShareId,
  TurnItem,
} from "@polaris/protocol";
import {
  Effect,
  Fiber,
  type Layer,
  Option,
  Predicate,
  Redacted,
  type Schema,
  type Scope,
  Stream,
} from "effect";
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
) => {
  const harness = driver.latest(sessionId)!;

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
};

/** Starts a Secret Request in the background; resolves with it once it is pending. */
const askFor = (
  sessionId: SessionId,
  asked: Partial<SecretRequestInput["call"]>,
  timeoutMs = 60_000
) =>
  Effect.gen(function* () {
    const engine = yield* Engine;
    const before = (yield* waitFor(() => true)).sessions.get(sessionId)?.pending.size ?? 0;

    const fiber = yield* engine
      .requestSecret(sessionId, {
        ...ASKED,
        placeholder: null,
        timeoutMs,
        call: { id: null, arguments: ASKED, caller: null, ...asked },
      })
      .pipe(Effect.forkScoped);

    const model = yield* waitFor((m) => (m.sessions.get(sessionId)?.pending.size ?? 0) > before);
    const request = [...model.sessions.get(sessionId)!.pending.values()].at(-1)!;

    return { fiber, requestId: request.id, request };
  });

/** A Secret Request from its running call, found by its arguments. */
const ask = (driver: Driver, sessionId: SessionId, timeoutMs = 60_000) =>
  Effect.suspend(() => {
    running(driver, sessionId, `call-${crypto.randomUUID()}`);

    return askFor(sessionId, {}, timeoutMs);
  });

const respond = (sessionId: SessionId, requestId: RequestId, decision: ApprovalDecision) =>
  dispatch(Command.cases.RespondToApproval.make({ sessionId, requestId, decision }));

/** Every event payload the Host wrote to its log, as stored. */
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
        const { fiber, requestId, request } = yield* ask(driver, S);
        expect(request.kind).toBe("secret");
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
        yield* startWorking(S);
        const { fiber, requestId } = yield* ask(driver, S);
        yield* (yield* Engine).provideSecret(S, requestId, Redacted.make(VALUE), "Mac");
        yield* Fiber.join(fiber);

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
        yield* waitFor((m) => m.sessions.get(S)?.pending.size === 1);
        harness.emit(HarnessEvent.TurnEnded({ turnId, status: "completed", error: null }));
        harness.emit(HarnessEvent.ReplySuggested({ turnId, text: said }));
        yield* waitFor((m) => m.sessions.get(S)?.session.title === "the key is [secret]");
      })
    );

    expect(loggedPayloads(filename)).toContain("the key is [secret]");
    expect(loggedPayloads(filename)).not.toContain(VALUE);
  });

  test("a Harness that exits with a live secret in its error never logs it", async () => {
    const { layer, filename, driver } = setup();
    const S = SessionId.make("secret-harness-exit");

    await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking(S);
        const { fiber, requestId } = yield* ask(driver, S);
        yield* (yield* Engine).provideSecret(S, requestId, Redacted.make(VALUE), "Mac");
        yield* Fiber.join(fiber);

        driver.latest(S)!.emit(HarnessEvent.Exited({ error: `crashed with ${VALUE}` }));
        yield* waitFor((m) => m.sessions.get(S)?.session.state !== "working");
      })
    );

    expect(loggedPayloads(filename)).toContain("crashed with [secret]");
    expect(loggedPayloads(filename)).not.toContain(VALUE);
  });

  test("a user's shell command Turn never logs a live secret it prints (V-292)", async () => {
    const { layer, filename, driver } = setup(makeFakeDriver("claude", { shellCommand: true }));
    const S = SessionId.make("secret-shell-turn");

    await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking(S, "claude");
        const { fiber, requestId } = yield* ask(driver, S);
        yield* (yield* Engine).provideSecret(S, requestId, Redacted.make(VALUE), "Mac");
        const outcome = yield* Fiber.join(fiber);
        const file = Predicate.isTagged(outcome, "Saved") ? outcome.file : "";
        const harness = driver.latest(S)!;
        const turnId = harness.turns[0]!.turnId;
        harness.emit(HarnessEvent.TurnEnded({ turnId, status: "completed", error: null }));
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");

        yield* dispatch(
          Command.cases.RunShellCommand.make({ sessionId: S, command: `cat ${shellPath(file)}` })
        );
        yield* waitUntil(() => loggedPayloads(filename).includes('"origin":"user"'), 10_000);
      })
    );

    expect(loggedPayloads(filename)).toContain("[secret]");
    expect(loggedPayloads(filename)).not.toContain(VALUE);
  });

  test("a user's shell command never streams part of a live secret, also when the cap cuts inside it (V-304)", async () => {
    const { layer, filename, driver } = setup(makeFakeDriver("claude", { shellCommand: true }));
    const S = SessionId.make("secret-shell-progress");
    const shown: string[] = [];
    const prefix = VALUE.slice(0, 12);
    const printed = join(tempDir(), "printed");

    const userItems = () => loggedPayloads(filename).split('"origin":"user"').length - 1;

    await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking(S, "claude");
        const { fiber, requestId } = yield* ask(driver, S);
        yield* (yield* Engine).provideSecret(S, requestId, Redacted.make(VALUE), "Mac");
        const outcome = yield* Fiber.join(fiber);
        const file = Predicate.isTagged(outcome, "Saved") ? outcome.file : "";
        const harness = driver.latest(S)!;
        harness.emit(
          HarnessEvent.TurnEnded({
            turnId: harness.turns[0]!.turnId,
            status: "completed",
            error: null,
          })
        );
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

        // Two writes 300 ms apart, so a progress update falls between them.
        yield* dispatch(
          Command.cases.RunShellCommand.make({
            sessionId: S,
            command: `printf %s ${prefix}; sleep 0.3; printf %s ${VALUE.slice(12)}`,
          })
        );
        yield* waitUntil(() => userItems() === 1 && harness.turns.length === 2, 10_000);
        harness.emit(
          HarnessEvent.TurnEnded({
            turnId: harness.turns[1]!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");

        // Output cut at the cap 10 characters into the secret.
        yield* dispatch(
          Command.cases.RunShellCommand.make({
            sessionId: S,
            command: `head -c ${SHELL_OUTPUT_LIMIT * 2 - 10} /dev/zero | tr '\\0' B; cat ${shellPath(file)}`,
          })
        );
        yield* waitUntil(() => userItems() === 2 && harness.turns.length === 3, 10_000);
        harness.emit(
          HarnessEvent.TurnEnded({
            turnId: harness.turns[2]!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");

        // Interrupted after printing part of the secret.
        yield* dispatch(
          Command.cases.RunShellCommand.make({
            sessionId: S,
            command: `head -c 12 ${shellPath(file)}; touch ${shellPath(printed)}; sleep 30`,
          })
        );
        yield* waitUntil(() => existsSync(printed), 10_000);
        yield* dispatch(Command.cases.Interrupt.make({ sessionId: S }));
        yield* waitUntil(() => userItems() === 3, 10_000);
      })
    );

    expect(shown.length).toBeGreaterThan(0);

    for (const output of shown) expect(output).not.toContain(prefix);

    expect(loggedPayloads(filename)).toMatch(/"output":"B+\[secret\]\\n… \d+ more characters"/);
    expect(loggedPayloads(filename)).not.toMatch(/"output":"[^"]*tskey-auth/);
  });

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
    const S = SessionId.make("secret-declined-empty");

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
        const { fiber, requestId } = yield* ask(driver, S, 50);
        const outcome = yield* Fiber.join(fiber);
        const model = yield* waitFor(() => true);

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

        const model = yield* waitFor(() => true);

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

        const model = yield* waitFor(() => true);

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
      })
    );

    expect(driver.latest(S)?.responses).toEqual([]);
  });

  test("a live secret a command prints is redacted before it is recorded", async () => {
    const { layer, driver, filename } = setup();
    const S = SessionId.make("secret-redacted");

    await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking(S);
        const { fiber, requestId } = yield* ask(driver, S);
        yield* (yield* Engine).provideSecret(S, requestId, Redacted.make(VALUE), "Mac");
        yield* Fiber.join(fiber);
        const harness = driver.latest(S)!;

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
        yield* waitUntil(() => loggedPayloads(filename).includes("cmd-1"));
      })
    );

    const logged = loggedPayloads(filename);
    expect(logged).toContain('"output":"[secret]\\n"');
    expect(logged).not.toContain(VALUE);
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
        yield* startWorking(S);
        const { fiber, requestId } = yield* ask(driver, S);
        yield* (yield* Engine).provideSecret(S, requestId, Redacted.make(VALUE), "Mac");
        const outcome = yield* Fiber.join(fiber);
        const harness = driver.latest(S)!;
        harness.emit(
          HarnessEvent.TurnEnded({
            turnId: harness.turns[0]!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
        yield* dispatch(
          Command.cases.ArchiveSession.make({ sessionId: S, deleteMergedBranch: false })
        );
        const file = Predicate.isTagged(outcome, "Saved") ? outcome.file : "";
        expect(existsSync(file)).toBe(true);
        // The archive reactor runs after the commit.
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
          running(driver, S, "other", { label: "GitHub token", reason: "For gh" });
          running(driver, S, "first", { reason: ASKED.reason, label: ASKED.label });
          running(driver, S, "second", ASKED);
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
          running(driver, S, "toolu_a", ASKED);
          running(driver, S, "toolu_b", ASKED, subagent);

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
          running(driver, S, "first");
          const one = yield* askFor(S, {});
          yield* respond(S, one.requestId, ApprovalDecision.cases.Deny.make({ reason: null }));
          yield* Fiber.join(one.fiber);
          running(driver, S, "second");

          return [one.request.callId, (yield* askFor(S, {})).request.callId];
        })
      );

      expect(named).toEqual(["first", "second"]);
    });

    /** An OpenCode session: its own session id recorded, as `CursorAssigned` does. */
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
          running(driver, S, "exec-old", { code: "1" }, null, "execute");
          running(driver, S, "exec-main", { code: "2" }, null, "execute");
          running(driver, S, "exec-child", { code: "3" }, SubagentId.make("ses_child"), "execute");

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
          running(driver, S, "exec-main", { code: "1" }, null, "execute");

          const asking = yield* Effect.forkScoped(askFor(S, { caller: child }));
          yield* Effect.sleep(50);
          running(driver, S, "exec-child", { code: "2" }, child, "execute");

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
