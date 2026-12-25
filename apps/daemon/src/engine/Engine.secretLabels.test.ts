/** What a question offers is recorded without live secrets, and answered in the words offered (V-276). */
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import type { AskUserQuestionInput } from "@anthropic-ai/claude-agent-sdk/sdk-tools";
import {
  ApprovalDecision,
  ApprovalQuestion,
  Command,
  CommandRejected,
  QuestionOption,
  RequestId,
  SessionId,
  SessionPlacement,
  TurnItem,
} from "@polaris/protocol";
import { Effect, Fiber, type Layer, Redacted, type Scope } from "effect";
import { makeClaudeDriver } from "../harness/claude/ClaudeDriver.ts";
import { assistant, FakeClaude } from "../harness/claude/fakeClaude.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import type { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import { ownPolarisHome } from "./polarisHome.testing.ts";
import { UserDecisionOutcome } from "./userDecisions.ts";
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

ownPolarisHome();

type Env = Engine | EventStore;

const VALUE = "tskey-auth-k3y-never-logged";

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

const secretInput = { label: "Key", reason: "To test" };

type ReportSecretCall = (id: string, input: typeof secretInput) => void;

const codexSecretCalls = Effect.fnUntraced(function* (
  driver: ReturnType<typeof makeFakeDriver>,
  sessionId: SessionId
) {
  yield* waitUntil(() => driver.latest(sessionId)?.turns.length === 1);
  const harness = driver.latest(sessionId)!;
  const turnId = harness.turns[0]!.turnId;

  return ((id, input) => {
    const item = TurnItem.cases.ToolCall.make({
      id,
      name: "polaris.request_secret",
      input,
      output: null,
      status: "running",
      startedAt: null,
    });

    harness.emit(HarnessEvent.ItemUpdated({ turnId, item }));
  }) satisfies ReportSecretCall;
});

/** Makes `value` a live secret on the Host, as a Secret Request the user answers. */
const provide = Effect.fnUntraced(function* (
  sessionId: SessionId,
  value: string,
  reportCall: ReportSecretCall
) {
  const engine = yield* Engine;
  const callId = `secret-${cid()}`;

  reportCall(callId, secretInput);

  const request = yield* engine
    .requestSecret(sessionId, {
      ...secretInput,
      placeholder: null,
      timeoutMs: 60_000,
      call: { id: null, arguments: secretInput, caller: null },
    })
    .pipe(Effect.forkScoped);

  const secretIn = (pending: Iterable<{ readonly id: RequestId; readonly kind: string }>) =>
    [...pending].find(({ kind }) => kind === "secret");

  const model = yield* waitFor(
    (m) => secretIn(m.sessions.get(sessionId)?.pending.values() ?? []) !== undefined
  );

  const { id } = secretIn(model.sessions.get(sessionId)!.pending.values())!;
  expect(model.sessions.get(sessionId)?.pending.get(id)?.callId).toBe(callId);
  yield* engine.provideSecret(sessionId, id, Redacted.make(value), "Mac");
  yield* Fiber.join(request);
});

const respond = (sessionId: SessionId, requestId: RequestId, decision: ApprovalDecision) =>
  dispatch(Command.cases.RespondToApproval.make({ sessionId, requestId, decision }));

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

test("V-276: option labels never log a live secret, and an answer still sends the label offered", async () => {
  const { layer, filename, driver } = setup();
  const S = SessionId.make("secret-labels");
  const OTHER = "tskey-auth-another-one";
  const keep = `Retry with ${VALUE}`;
  const swap = `Retry with ${OTHER}`;

  await run(
    layer,
    Effect.gen(function* () {
      yield* startWorking(S);
      const reportCall = yield* codexSecretCalls(driver, S);
      yield* provide(S, VALUE, reportCall);
      yield* provide(S, OTHER, reportCall);

      const harness = driver.latest(S)!;
      const labels = [keep, swap, "Ask for a new one"];
      const options = labels.map((label) => new QuestionOption({ label, description: null }));
      const shown = ["Retry with [secret]", "Retry with [secret] (2)", "Ask for a new one"];

      const question = (multiSelect: boolean) =>
        new ApprovalQuestion({ header: "Key", question: "Which?", options, multiSelect });

      /** Asks, checks what is recorded, answers it, and returns what the Harness was sent. */
      const answered = Effect.fnUntraced(function* (
        id: string,
        questions: ReadonlyArray<ApprovalQuestion>,
        text: string,
        answers?: ReadonlyArray<ReadonlyArray<string>>
      ) {
        const requestId = RequestId.make(id);
        harness.emit(
          HarnessEvent.ApprovalRequested({
            turnId: harness.turns[0]!.turnId,
            requestId,
            kind: "question",
            title: "Which?",
            detail: null,
            options: labels,
            questions,
          })
        );
        const model = yield* waitFor((m) => m.sessions.get(S)?.pending.has(requestId) === true);
        const pending = model.sessions.get(S)!.pending.get(requestId)!;
        expect(pending.options).toEqual(shown);

        for (const recorded of pending.questions)
          expect(recorded.options.map(({ label }) => label)).toEqual(shown);
        yield* respond(
          S,
          requestId,
          ApprovalDecision.cases.Answer.make(answers === undefined ? { text } : { text, answers })
        );
        yield* waitUntil(() => harness.responses.some((sent) => sent.requestId === requestId));

        return harness.responses.find((sent) => sent.requestId === requestId)!.decision;
      });

      const [first, both, last] = [shown[0]!, `${shown[1]}, ${shown[2]}`, shown[2]!];

      expect(yield* answered("picked", [question(false)], first, [[first]])).toMatchObject({
        text: keep,
        answers: [[keep]],
      });
      // Extensions send only the text; without questions, `options` are the choices.
      expect(yield* answered("text", [question(false)], shown[1]!)).toMatchObject({ text: swap });
      expect(yield* answered("plain", [], shown[1]!)).toMatchObject({ text: swap });
      expect(
        yield* answered("many", [question(false), question(true)], `${last}\n${both}`, [
          [last],
          [shown[1]!, last],
        ])
      ).toMatchObject({ text: `${last}\n${swap}, ${last}`, answers: [[last], [swap, last]] });
      expect(
        yield* answered("typed", [question(false)], "Use neither", [["Use neither"]])
      ).toMatchObject({ text: "Use neither", answers: [["Use neither"]] });
    })
  );

  const logged = loggedPayloads(filename);
  expect(logged).not.toContain(VALUE);
  expect(logged).not.toContain(OTHER);
});

const QUESTION = "Which actions should I take?";

const claudeQuestion = ([a, b, c, d]: readonly [string, string, string, string]) =>
  ({
    questions: [
      {
        header: "Actions",
        question: QUESTION,
        multiSelect: true,
        options: [
          { label: a, description: "First action" },
          { label: b, description: "Second action" },
          { label: c, description: "Third action" },
          { label: d, description: "Fourth action" },
        ],
      },
    ],
  }) satisfies AskUserQuestionInput;

const withClaudeQuestion = <E>(
  input: Pick<AskUserQuestionInput, "questions">,
  answer: (
    sessionId: SessionId,
    requestId: RequestId
  ) => Effect.Effect<Record<string, string>, E, Env>
) => {
  const sdk = new FakeClaude();
  const driver = makeClaudeDriver({ claudePath: () => process.execPath, query: sdk.query });
  const filename = join(tempDir(), "state.sqlite");

  const layer = engineLayer({
    filename,
    fakes: makeFakes(),
    drivers: [{ ...makeFakeDriver("claude"), driver }],
  });

  const sessionId = SessionId.make("claude-secret-labels");

  return run(
    layer,
    Effect.gen(function* () {
      yield* startWorking(sessionId, "claude");
      yield* Effect.promise(() => sdk.nextInput(0));
      yield* provide(sessionId, VALUE, (id, input) => {
        sdk.emit(
          assistant(`message-${id}`, [
            { type: "tool_use", id, name: "mcp__polaris__request_secret", input },
          ])
        );
      });

      const permission = yield* Effect.sync(() => ({
        result: sdk.askPermission("AskUserQuestion", input, { toolUseID: "which-actions" }),
      }));

      const model = yield* waitFor((m) => (m.sessions.get(sessionId)?.pending.size ?? 0) > 0);
      const [request] = model.sessions.get(sessionId)!.pending.values();

      const expected = yield* answer(sessionId, request!.id);

      expect(yield* Effect.promise(() => permission.result)).toEqual({
        behavior: "allow",
        updatedInput: { ...input, answers: expected },
      });
      expect(loggedPayloads(filename)).not.toContain(VALUE);
    })
  );
};

test.each([
  {
    name: "a complete label with a comma is the only match",
    labels: ["Keep", `Keep, Retry with ${VALUE}`, "Read", "Inspect"] as const,
    text: "Keep, Retry with [secret]",
    expected: `Keep, Retry with ${VALUE}`,
  },
  {
    name: "a unique parse can include a label with a comma",
    labels: ["Keep", `Retry with ${VALUE}, Inspect`, "Read", "Summarize"] as const,
    text: "Keep, Retry with [secret], Inspect",
    expected: `Keep, Retry with ${VALUE}, Inspect`,
  },
])("VF11: Claude receives the offered labels when $name", ({ labels, text, expected }) =>
  withClaudeQuestion(claudeQuestion(labels), (sessionId, requestId) =>
    respond(sessionId, requestId, ApprovalDecision.cases.Answer.make({ text })).pipe(
      Effect.as({ [QUESTION]: expected })
    )
  )
);

const frequency = {
  header: "Frequency",
  question: "How often?",
  multiSelect: false,
  options: [
    { label: "Once", description: "Run once" },
    { label: "Daily", description: "Run each day" },
  ],
} satisfies AskUserQuestionInput["questions"][0];

const ambiguous = claudeQuestion([
  "Keep",
  "Keep, Retry with [secret]",
  `Retry with ${VALUE}, Inspect`,
  "Inspect",
]);

const ambiguousText = "Keep, Retry with [secret], Inspect";

const picked = ["Keep", "Retry with [secret], Inspect"];

const exactText = `Keep, Retry with ${VALUE}, Inspect`;

test.each([
  {
    name: "a full label that can also be read as two picks",
    input: claudeQuestion(["Keep", `Retry with ${VALUE}`, "Keep, Retry with [secret]", "Inspect"]),
    text: "Keep, Retry with [secret]",
    partial: undefined,
    answers: [["Keep, Retry with [secret]"]],
    expected: { [QUESTION]: "Keep, Retry with [secret]" },
  },
  {
    name: "a text-only answer",
    input: ambiguous,
    text: ambiguousText,
    partial: undefined,
    answers: [picked],
    expected: { [QUESTION]: exactText },
  },
  {
    name: "a missing selection in a multi-question answer",
    input: { questions: [...ambiguous.questions, frequency] } satisfies AskUserQuestionInput,
    text: `  ${ambiguousText}\nOnce`,
    partial: [[], ["Once"]],
    answers: [picked, ["Once"]],
    expected: { [QUESTION]: exactText, [frequency.question]: "Once" },
  },
])("VF11: Claude's question stays pending for $name until the user picks options", (data) =>
  withClaudeQuestion(data.input, (sessionId, requestId) =>
    Effect.gen(function* () {
      const { text, partial, answers, expected } = data;

      const rejected = yield* respond(
        sessionId,
        requestId,
        ApprovalDecision.cases.Answer.make(
          partial === undefined ? { text } : { text, answers: partial }
        )
      ).pipe(Effect.flip);

      if (!(rejected instanceof CommandRejected)) throw rejected;
      expect(rejected.reason).toContain("Pick the options");
      const model = yield* waitFor(() => true);
      expect(model.sessions.get(sessionId)?.pending.has(requestId)).toBe(true);
      expect(model.sessions.get(sessionId)?.session.state).toBe("needs-you");
      yield* respond(sessionId, requestId, ApprovalDecision.cases.Answer.make({ text, answers }));

      return expected;
    })
  )
);

test("V-276: a decision Polaris asks for logs no live secret and returns the label offered", async () => {
  const { layer, filename, driver } = setup();
  const S = SessionId.make("secret-decision");
  const label = `Keep ${VALUE}`;

  const outcome = await run(
    layer,
    Effect.gen(function* () {
      yield* startWorking(S);
      const reportCall = yield* codexSecretCalls(driver, S);
      yield* provide(S, VALUE, reportCall);

      const asked = yield* (yield* Engine)
        .askUser(S, {
          // The title is cut inside the value.
          text: `${"x".repeat(70)} ${VALUE}`,
          options: [{ label }, { label: "Drop it" }],
          timeoutMs: 60_000,
        })
        .pipe(Effect.forkScoped);

      const model = yield* waitFor((m) => (m.sessions.get(S)?.pending.size ?? 0) > 0);
      const [pending] = model.sessions.get(S)!.pending.values();
      expect(pending!.options).toEqual(["Keep [secret]", "Drop it"]);
      yield* respond(S, pending!.id, ApprovalDecision.cases.Answer.make({ text: "Keep [secret]" }));

      return yield* Fiber.join(asked);
    })
  );

  expect(outcome).toEqual(UserDecisionOutcome.Answered({ text: label }));
  expect(loggedPayloads(filename)).not.toContain(VALUE.slice(0, 8));
});
