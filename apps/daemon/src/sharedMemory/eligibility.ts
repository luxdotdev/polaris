import type {
  LessonSourceTurn,
  SessionId,
  SharedMemoryError,
  WorkspaceId,
} from "@polaris/protocol";
import { Context, type Effect } from "effect";
import type { ReadModel } from "../store/model.ts";
import type { MemoryWriteGuard } from "./service.ts";

/** Resolved by the Daemon after authenticating a local session, never decoded from tool input. */
export interface MemoryAgentContext {
  readonly sessionId: SessionId;
  readonly workspaceId: WorkspaceId;
  /** Null before a first Turn; a write needs a current Turn from this Agent Session. */
  readonly sourceTurn: LessonSourceTurn | null;
}

export interface MemoryEligibilityFacts {
  readonly enabled: boolean;
  readonly local: boolean;
  readonly private: boolean;
  readonly inspector: boolean;
  readonly pairedSweep: boolean;
}

export const canUseSharedMemory = ({
  enabled,
  local,
  private: isPrivate,
  inspector,
  pairedSweep,
}: MemoryEligibilityFacts): boolean => enabled && local && isPrivate && !inspector && !pairedSweep;

/** One live check for startup and MCP list/call, including cached calls and approval continuation. */
export class SharedMemoryEligibility extends Context.Service<
  SharedMemoryEligibility,
  {
    readonly forSession: (
      sessionId: SessionId
    ) => Effect.Effect<MemoryAgentContext, SharedMemoryError>;
    readonly forMutation: (
      context: MemoryAgentContext,
      since: number,
      verifyCaller: (model: ReadModel) => void
    ) => MemoryWriteGuard;
    /** Fence nonempty delivery, including session-visible Approval detail, against Shares and Forks. */
    readonly recordExposure: (sessionId: SessionId) => Effect.Effect<void, SharedMemoryError>;
  }
>()("polaris/daemon/shared-memory/Eligibility") {}
