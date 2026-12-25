import {
  RequestId,
  SharedMemoryError,
  type ForgetLessonInput,
  type SessionId,
} from "@polaris/protocol";
import { Effect, Option, Predicate, Result } from "effect";
import { Engine } from "../../engine/Engine.ts";
import { withoutLiveSecrets } from "../../secrets/liveRedaction.ts";
import { SharedMemoryEligibility } from "../../sharedMemory/eligibility.ts";
import {
  memoryMutationReceipt,
  SharedMemory,
  type LessonMutation,
  type MemoryAgent,
  type MemoryApprovalChange,
  type MemoryMutationReceipt,
  type MemoryWriteGuard,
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
  withMemoryOutcome,
} from "./memoryFormat.ts";
import { sessionTool } from "./session.ts";
import {
  errorResult,
  rejection,
  type BoundTool,
  type ConstellationCommands,
  type McpToolResult,
} from "./shared.ts";

export type LiveMemoryBinding = () => McpBinding | null;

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
  commands: ConstellationCommands,
  onRetryJoin?: () => void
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
      ids: idempotency(undefined, onRetryJoin),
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

const isLiveCaller = (binding: McpBinding, authenticate: LiveMemoryBinding) => {
  const expected = JSON.stringify(binding);

  return (model: ReadModel) => {
    const live = authenticate();

    return live !== null && JSON.stringify(live) === expected && bindingIsCurrent(model, live);
  };
};

const access = (ports: Ports, binding: McpBinding, authenticate: LiveMemoryBinding) => {
  const authorized = isLiveCaller(binding, authenticate);

  return Effect.gen(function* () {
    const context = yield* ports.eligibility
      .forSession(binding.sessionId)
      .pipe(Effect.mapError(memoryRefusal));

    if (!authorized(yield* ports.model)) return yield* ineligible();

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

const secretInLesson = () =>
  rejection(
    "E-MEMORY-SECRET",
    "The lesson contains a live secret",
    "Write the lesson without the secret's value. Name the secret if the lesson needs it."
  );

const authorityError = () =>
  new SharedMemoryError({
    reason: "ineligible",
    message: "Shared Memory authority changed before the write",
    fix: "Check the live turn and user access before trying again.",
  });

/** Reasons that tell the caller something about a lesson it wasn't shown (V-55). */
const REVEALING: ReadonlySet<SharedMemoryError["reason"]> = new Set([
  "conflict",
  "protected",
  "capacity",
]);

/** A refused change. One that reveals a saved lesson fences the session first, as a recall does. */
const refusedChange =
  ({ eligibility }: Ports, sessionId: SessionId) =>
  (error: SharedMemoryError) =>
    (REVEALING.has(error.reason) ? eligibility.recordExposure(sessionId) : Effect.void).pipe(
      Effect.mapError(memoryRefusal),
      Effect.andThen(Effect.fail(memoryRefusal(error)))
    );

const approvedMutation = Effect.fnUntraced(function* (
  ports: Ports,
  check: ReturnType<typeof access>,
  actor: MemoryAgent,
  change: MemoryApprovalChange,
  requestId: RequestId,
  guardFor: (owner?: () => boolean) => MemoryWriteGuard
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

  if (
    !Predicate.isTagged(decision, "Answered") ||
    decision.text !== APPROVE ||
    decision.memoryOwner === undefined
  )
    return yield* notApproved();

  return yield* ports.store
    .applyApproved(actor, change, requestId, guardFor(decision.memoryOwner))
    .pipe(Effect.catch(refusedChange(ports, actor.context.sessionId)));
});

const remember = (
  { store }: Ports,
  actor: MemoryAgent,
  { id, expectedRevision, title, body, scope }: RememberInput,
  requestId: RequestId,
  guard: MemoryWriteGuard
) =>
  id !== undefined && expectedRevision !== undefined
    ? store.revise(actor, { id, expectedRevision, title, body, requestId }, guard)
    : store.create(
        actor,
        scope === undefined ? { title, body, requestId } : { title, body, scope, requestId },
        guard
      );

/** Whether a lesson holds a live secret, as written or as its Approval would show it (ADR 0089). */
const holdsLiveSecret = (input: RememberInput | ForgetLessonInput) => {
  if (!("body" in input)) return false;
  const { title, body } = input;

  return [title, body, JSON.stringify({ title, body }, null, 2)].some(
    (text) => withoutLiveSecrets(text) !== text
  );
};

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
  const authorized = isLiveCaller(binding, authenticate);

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
      id: RequestId,
      guard: MemoryWriteGuard
    ) => Effect.Effect<LessonMutation<MemoryMutationReceipt>, SharedMemoryError>
  ) {
    const { sequence } = yield* ports.model;
    const context = yield* check;

    if (holdsLiveSecret(input)) return yield* secretInLesson();

    if (context.sourceTurn === null) return yield* noTurn();
    const actor: MemoryAgent = { kind: "agent", context };
    const { requestId, payload } = splitMutation(input);
    const call = ports.ids.begin(sessionId, tool, requestId, payload);
    const key = requestId ?? RequestId.make(call.id);

    const guardFor = (owner?: () => boolean) =>
      ports.eligibility.forMutation(context, sequence, (model) => {
        if (!authorized(model) || owner?.() === false) throw authorityError();

        // The value may have gone live while the Approval was open.
        if (holdsLiveSecret(input)) throw authorityError();
      });

    let applied = false;

    const change: Effect.Effect<McpToolResult> = Effect.gen(function* () {
      const attempt = (as: MemoryAgent) =>
        run(as, input, key, guardFor()).pipe(Effect.catch(refusedChange(ports, sessionId)));

      const first = yield* attempt({ ...actor, unfenced: true });

      // The answer names a saved lesson: fence before the change applies, as a recall does (V-568).
      const mutation =
        first.kind === "fence-required"
          ? yield* ports.eligibility
              .recordExposure(sessionId)
              .pipe(Effect.mapError(memoryRefusal), Effect.andThen(attempt(actor)))
          : first;

      if (mutation.kind === "fence-required") return yield* ineligible();

      const receipt =
        mutation.kind !== "approval-required"
          ? mutation.value
          : yield* approvedMutation(ports, check, actor, mutation.change, key, guardFor);

      applied = mutation.kind !== "replayed";

      return mutationReceipt(tool, memoryMutationReceipt(receipt));
    }).pipe(
      Effect.catchTag("ConstellationRejected", (error) => Effect.succeed(errorResult(error)))
    );

    const result = yield* ports.ids.once(call.id, change, (result) => result.isError !== true);

    // Joined or cached calls get the receipt, not a second completed change.
    if (!applied) return result;
    const operation = tool === "forget" ? "forget" : input.id === undefined ? "write" : "update";

    return withMemoryOutcome(result, { operation, count: 1 });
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
      (input) =>
        mutate("remember", input, (actor, input, id, guard) =>
          remember(ports, actor, input, id, guard)
        ),
      { annotations: rememberTool.annotations }
    ),
    sessionTool(
      forget.name,
      forget.description,
      forget.input,
      (input) =>
        mutate("forget", input, (actor, input, requestId, guard) =>
          ports.store.forget(actor, { ...input, requestId }, guard)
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
