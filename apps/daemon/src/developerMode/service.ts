import type { DeveloperMode, WorkspaceId } from "@polaris/protocol";
import { Context, type Effect, type Stream } from "effect";

/**
 * Whether agents in `workspaceId` may read what Polaris records of itself: the one answer behind
 * Self-Traces, Daemon self-profiling and Daemon Sources (ENG-1402).
 */
export const isPolarisWorkspace = (mode: DeveloperMode, workspaceId: WorkspaceId | undefined) =>
  mode.effective && mode.polarisWorkspaceId !== null && mode.polarisWorkspaceId === workspaceId;

/** This Host's Developer Mode, as the Daemon's own tracers read it (ENG-708). */
export class DeveloperModeState extends Context.Service<
  DeveloperModeState,
  {
    readonly current: Effect.Effect<DeveloperMode>;
    readonly changes: Stream.Stream<DeveloperMode>;
  }
>()("polaris/developerMode/DeveloperModeState") {}
