import { Schema } from "effect";
import { SHARED_MEMORY_LIMITS } from "./sharedMemory.ts";

/** Count-only metadata on the MCP result, beside the agent's existing text (ADR 0123). */
export const SHARED_MEMORY_OUTCOME_META = "polaris/shared-memory-outcome";

export const SharedMemoryToolOutcome = Schema.Union([
  Schema.Struct({
    operation: Schema.Literal("recall"),
    count: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(SHARED_MEMORY_LIMITS.results)
    ),
  }),
  Schema.Struct({
    operation: Schema.Literals(["write", "update", "forget"]),
    count: Schema.Literal(1),
  }),
]);

export type SharedMemoryToolOutcome = typeof SharedMemoryToolOutcome.Type;
