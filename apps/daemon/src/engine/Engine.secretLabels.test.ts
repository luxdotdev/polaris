/** What a question offers is recorded without live secrets, and answered in the words offered (V-276). */
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import {
  ApprovalDecision,
  ApprovalQuestion,
  Command,
  QuestionOption,
  RequestId,
  SessionId,
  SessionPlacement,
} from "@polaris/protocol";
import { Effect, Fiber, type Layer, Redacted, type Scope } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import type { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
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

const startWorking = (sessionId: SessionId) =>
  Effect.gen(function* () {
    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
    const model = yield* waitFor((m) => m.workspaces.size > 0);
    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId,
        workspaceId: [...model.workspaces.values()][0]!.id,
        harness: "codex",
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

/** Makes `value` a live secret on the Host, as a Secret Request the user answers. */
const provide = Effect.fnUntraced(function* (sessionId: SessionId, value: string) {
  const engine = yield* Engine;
  const asked = { label: "Key", reason: "To test" };

  const request = yield* engine
    .requestSecret(sessionId, {
      ...asked,
      placeholder: null,
      timeoutMs: 60_000,
      call: { id: null, arguments: asked, caller: null },
    })
    .pipe(Effect.forkScoped);

  const secretIn = (pending: Iterable<{ readonly id: RequestId; readonly kind: string }>) =>
    [...pending].find(({ kind }) => kind === "secret");

  const model = yield* waitFor(
    (m) => secretIn(m.sessions.get(sessionId)?.pending.values() ?? []) !== undefined
  );

  const { id } = secretIn(model.sessions.get(sessionId)!.pending.values())!;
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
      yield* provide(S, VALUE);
      yield* provide(S, OTHER);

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

test("V-276: a decision Polaris asks for logs no live secret and returns the label offered", async () => {
  const { layer, filename } = setup();
  const S = SessionId.make("secret-decision");
  const label = `Keep ${VALUE}`;

  const outcome = await run(
    layer,
    Effect.gen(function* () {
      yield* startWorking(S);
      yield* provide(S, VALUE);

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
