import { RequestId, type ForgetLessonInput, type SharedMemoryError } from "@polaris/protocol";
import { Effect, Option, Predicate, Result } from "effect";
import { Engine } from "../../engine/Engine.ts";
import { SharedMemoryEligibility } from "../../sharedMemory/eligibility.ts";
import {
  memoryMutationReceipt,
  SharedMemory,
  type LessonMutation,
  type MemoryAgent,
  type MemoryApprovalChange,
  type MemoryMutationReceipt,
} from "../../sharedMemory/service.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { ReadModel } from "../../store/model.ts";
import { McpBinding } from "../binding.ts";
import { idempotency } from "./idempotency.ts";
import { memoryCatalog } from "./memoryCatalog.ts";
import {
  approvalQuestion,
  ineligible,
  memoryRefusal,
  mutationReceipt,
  recalledLesson,
  recalledLessons,
} from "./memoryFormat.ts";
import { sessionTool } from "./session.ts";
import {
  errorResult,
  rejection,
  type BoundTool,
  type ConstellationCommands,
  type McpToolResult,
} from "./shared.ts";

export type LiveMemoryBinding = Effect.Effect<McpBinding | null>;

type Ask = Engine["Service"]["askUser"];

type RememberInput = typeof memoryCatalog.remember.input.Type;

const APPROVE = "Apply this change";

const APPROVAL_MS = 50_000;

interface Ports {
  readonly store: SharedMemory["Service"];
  readonly model: EventStore["Service"]["model"];
  readonly eligibility: SharedMemoryEligibility["Service"];
  readonly ask: Ask;
  readonly ids: ReturnType<typeof idempotency>;
}

const localMemory = new WeakMap<ConstellationCommands, Ports>();

export const attachMemoryFromContext = Effect.fnUntraced(function* (
  commands: ConstellationCommands
) {
  localMemory.delete(commands);
  const store = yield* Effect.serviceOption(SharedMemory);
  const eligibility = yield* Effect.serviceOption(SharedMemoryEligibility);
  const engine = yield* Effect.serviceOption(Engine);

  const events = yield* Effect.serviceOption(EventStore);

  if (
    Option.isSome(store) &&
    Option.isSome(eligibility) &&
    Option.isSome(engine) &&
    Option.isSome(events)
  )
    localMemory.set(commands, {
      store: store.value,
      model: events.value.model,
      eligibility: eligibility.value,
      ask: engine.value.askUser,
      ids: idempotency(),
    });
});

/** The token subscriber can lag the graph that revoked an Attempt. */
const bindingIsCurrent = (model: ReadModel, binding: McpBinding) => {
  const graph = model.constellations.get(binding.constellationId)?.graph;
  const active = graph !== undefined && graph.state !== "archived" && graph.state !== "completed";

  return McpBinding.match(binding, {
    Plain: (plain) =>
      model.sessions.get(plain.sessionId)?.session.workspaceId === plain.workspaceId,
    Lead: (lead) => graph?.leadSessionId === lead.sessionId,
    Navigator: (navigator) => active && graph.navigatorSessionId === navigator.sessionId,
    Worker: (worker) =>
      active &&
      graph.attempts.some(
        (attempt) =>
          attempt.id === worker.attemptId &&
          attempt.sessionId === worker.sessionId &&
          attempt.hostId === graph.hostId &&
          (attempt.state === "working" || attempt.state === "blocked" || attempt.state === "review")
      ),
    Inspector: () => false,
  });
};

const access = (ports: Ports, binding: McpBinding, authenticate: LiveMemoryBinding) => {
  const expected = JSON.stringify(binding);

  return Effect.gen(function* () {
    const context = yield* ports.eligibility
      .forSession(binding.sessionId)
      .pipe(Effect.mapError(memoryRefusal));

    const live = yield* authenticate;

    if (
      live === null ||
      JSON.stringify(live) !== expected ||
      !bindingIsCurrent(yield* ports.model, live)
    )
      return yield* ineligible();

    return context;
  });
};

const noTurn = () =>
  rejection(
    "E-MEMORY-NO-TURN",
    "The source turn is no longer active",
    "Start a new turn before changing a lesson."
  );

const notApproved = () =>
  rejection(
    "E-MEMORY-NOT-APPROVED",
    "The owner did not approve this change in time",
    "Leave the lesson unchanged. Ask the user before starting a new request."
  );

const approvedMutation = Effect.fnUntraced(function* (
  ports: Ports,
  check: ReturnType<typeof access>,
  actor: MemoryAgent,
  change: MemoryApprovalChange,
  requestId: RequestId
) {
  const turn = actor.context.sourceTurn;

  if (turn === null) return yield* noTurn();

  if (change.kind !== "create")
    yield* ports.eligibility
      .recordExposure(actor.context.sessionId)
      .pipe(Effect.mapError(memoryRefusal));

  const checkTurn = Effect.flatMap(check, (current) =>
    current.sourceTurn?.turnId === turn.turnId && current.workspaceId === actor.context.workspaceId
      ? Effect.succeed(current)
      : Effect.fail(noTurn())
  );

  yield* checkTurn;

  const decision = yield* ports
    .ask(actor.context.sessionId, {
      text: approvalQuestion(change),
      options: [{ label: APPROVE }, { label: "Leave unchanged" }],
      timeoutMs: APPROVAL_MS,
      memory: { title: "Review this shared memory change", turnId: turn.turnId },
    })
    .pipe(Effect.mapError(notApproved));

  const context = yield* checkTurn;

  if (
    !Predicate.isTagged(decision, "Answered") ||
    decision.text !== APPROVE ||
    decision.stillAuthorized === undefined ||
    !(yield* decision.stillAuthorized.pipe(Effect.mapError(notApproved)))
  )
    return yield* notApproved();

  return yield* ports.store
    .applyApproved({ kind: "agent", context }, change, requestId)
    .pipe(Effect.mapError(memoryRefusal));
});

const remember = (
  { store }: Ports,
  actor: MemoryAgent,
  { id, expectedRevision, title, body, scope }: RememberInput,
  requestId: RequestId
) =>
  id !== undefined && expectedRevision !== undefined
    ? store.revise(actor, { id, expectedRevision, title, body, requestId })
    : store.create(
        actor,
        scope === undefined ? { title, body, requestId } : { title, body, scope, requestId }
      );

const splitMutation = ({ requestId, ...payload }: RememberInput | ForgetLessonInput) => ({
  requestId,
  payload,
});

const memoryTools = (
  ports: Ports,
  binding: McpBinding,
  authenticate: LiveMemoryBinding
): ReadonlyArray<BoundTool> => {
  const { sessionId } = binding;
  const check = access(ports, binding, authenticate);

  const deliver = (read: boolean) =>
    read
      ? ports.eligibility
          .recordExposure(sessionId)
          .pipe(Effect.mapError(memoryRefusal), Effect.andThen(check))
      : check;

  const mutate = Effect.fnUntraced(function* <I extends RememberInput | ForgetLessonInput>(
    tool: "remember" | "forget",
    input: I,
    run: (
      actor: MemoryAgent,
      input: I,
      id: RequestId
    ) => Effect.Effect<LessonMutation<MemoryMutationReceipt>, SharedMemoryError>
  ) {
    const context = yield* check;

    if (context.sourceTurn === null) return yield* noTurn();
    const actor: MemoryAgent = { kind: "agent", context };
    const { requestId, payload } = splitMutation(input);
    const call = ports.ids.begin(sessionId, tool, requestId, payload);
    const key = requestId ?? RequestId.make(call.id);

    const change: Effect.Effect<McpToolResult> = Effect.gen(function* () {
      const mutation = yield* run(actor, input, key).pipe(Effect.mapError(memoryRefusal));

      const receipt =
        mutation.kind !== "approval-required"
          ? mutation.value
          : yield* approvedMutation(ports, check, actor, mutation.change, key);

      return mutationReceipt(tool, memoryMutationReceipt(receipt));
    }).pipe(
      Effect.catchTag("ConstellationRejected", (error) => Effect.succeed(errorResult(error)))
    );

    return yield* ports.ids.once(call.id, change, (result) => result.isError !== true);
  });

  const { recall, remember: rememberTool, forget } = memoryCatalog;

  return [
    sessionTool(
      recall.name,
      recall.description,
      recall.input,
      ({ id, ...search }) =>
        Effect.gen(function* () {
          const actor: MemoryAgent = { kind: "agent", context: yield* check };

          if (id !== undefined) {
            const lesson = yield* ports.store
              .read(actor, { id })
              .pipe(Effect.mapError(memoryRefusal));

            yield* deliver(true);

            return recalledLesson(lesson);
          }

          const found = yield* ports.store
            .search(actor, search)
            .pipe(Effect.mapError(memoryRefusal));

          yield* deliver(found.lessons.length > 0);

          return recalledLessons(found);
        }),
      { annotations: recall.annotations }
    ),
    sessionTool(
      rememberTool.name,
      rememberTool.description,
      rememberTool.input,
      (input) => mutate("remember", input, (actor, input, id) => remember(ports, actor, input, id)),
      { annotations: rememberTool.annotations }
    ),
    sessionTool(
      forget.name,
      forget.description,
      forget.input,
      (input) =>
        mutate("forget", input, (actor, input, requestId) =>
          ports.store.forget(actor, { ...input, requestId })
        ),
      { annotations: forget.annotations }
    ),
  ];
};

export const availableMemoryTools = async (
  commands: ConstellationCommands,
  binding: McpBinding,
  live: LiveMemoryBinding | undefined
) => {
  const ports = localMemory.get(commands);

  if (ports === undefined || live === undefined || Predicate.isTagged(binding, "Inspector"))
    return [];
  const eligible = await Effect.runPromise(Effect.result(access(ports, binding, live)));

  return Result.isSuccess(eligible) ? memoryTools(ports, binding, live) : [];
};
