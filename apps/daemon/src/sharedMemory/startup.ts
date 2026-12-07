import { type AgentSession, SHARED_MEMORY_LIMITS } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import type { SharedMemoryEligibility } from "./eligibility.ts";
import type { SharedMemory } from "./service.ts";

const supported = new Set(["claude", "codex", "fx"]);

export const sharedMemoryAtStartup = Effect.fnUntraced(
  function* (input: {
    readonly fresh: boolean;
    readonly readOnly: boolean;
    readonly session: AgentSession;
    readonly memory: SharedMemory["Service"] | undefined;
    readonly eligibility: SharedMemoryEligibility["Service"] | undefined;
  }) {
    const { session, memory, eligibility } = input;

    if (
      !input.fresh ||
      input.readOnly ||
      memory === undefined ||
      eligibility === undefined ||
      !supported.has(session.harness) ||
      session.harnessCursor !== null ||
      session.forkedFromTurnId !== null ||
      Predicate.isTagged(session.starter, "RemoteAgent")
    )
      return undefined;

    const context = yield* eligibility.forSession(session.id);
    const { markdown } = yield* memory.brief({ kind: "agent", context });

    if (markdown.length === 0 || markdown.length > SHARED_MEMORY_LIMITS.brief) return undefined;
    yield* eligibility.recordExposure(session.id);

    return markdown;
  },
  Effect.orElseSucceed(() => undefined)
);
