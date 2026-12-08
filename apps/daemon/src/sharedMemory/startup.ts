import { type AgentSession, SHARED_MEMORY_LIMITS, type TurnId } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import type { SharedMemoryStartup } from "../harness/HarnessDriver.ts";
import type { SharedMemoryEligibility } from "./eligibility.ts";
import type { SharedMemory } from "./service.ts";

const supported = new Set(["claude", "codex"]);

export const sharedMemoryAtStartup = Effect.fnUntraced(
  function* (input: {
    readonly turnId: TurnId;
    readonly canDeliver: Effect.Effect<boolean>;
    readonly readOnly: boolean;
    readonly session: AgentSession;
    readonly memory: SharedMemory["Service"] | undefined;
    readonly eligibility: SharedMemoryEligibility["Service"] | undefined;
    readonly canAttach: Effect.Effect<boolean> | undefined;
  }) {
    const { session, memory, eligibility, canDeliver } = input;

    if (
      input.readOnly ||
      memory === undefined ||
      eligibility === undefined ||
      !supported.has(session.harness) ||
      session.harnessCursor !== null ||
      session.forkedFromTurnId !== null ||
      Predicate.isTagged(session.starter, "RemoteAgent")
    )
      return undefined;

    yield* eligibility.forSession(session.id);

    if (input.canAttach !== undefined && !(yield* input.canAttach)) return undefined;

    return {
      turnId: input.turnId,
      read: Effect.gen(function* () {
        if (!(yield* canDeliver)) return undefined;
        const context = yield* eligibility.forSession(session.id);
        const { markdown } = yield* memory.brief({ kind: "agent", context });

        if (
          markdown.length === 0 ||
          markdown.length > SHARED_MEMORY_LIMITS.brief ||
          !(yield* canDeliver)
        )
          return undefined;
        yield* eligibility.recordExposure(session.id);

        return (yield* canDeliver) ? markdown : undefined;
      }).pipe(Effect.orElseSucceed(() => undefined)),
    } satisfies SharedMemoryStartup;
  },
  Effect.orElseSucceed(() => undefined)
);
