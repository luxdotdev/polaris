import { DomainEvent, type SessionId, Worktree } from "@polaris/protocol";
import { Effect } from "effect";
import { worktreeIdFor } from "./decider.ts";
import type { EngineRuntime } from "./runtime.ts";

/** Records a worktree a Harness created, with its branch and head when git lists it. */
export const worktreeCreated = (rt: EngineRuntime["Service"], sessionId: SessionId, path: string) =>
  Effect.gen(function* () {
    const model = yield* rt.store.model;
    const record = model.sessions.get(sessionId);
    const workspace = record && model.workspaces.get(record.session.workspaceId);

    if (workspace === undefined) return;

    const listed = yield* rt.worktrees
      .list(workspace.path)
      .pipe(Effect.catch(() => Effect.succeed([])));

    const info = listed.find((w) => w.path === path);
    yield* rt.recordFor(sessionId, () => [
      DomainEvent.cases.WorktreeDetected.make({
        worktree: new Worktree({
          id: worktreeIdFor(path),
          workspaceId: workspace.id,
          path,
          branch: info?.branch ?? null,
          head: info?.head ?? "",
          createdBySessionId: sessionId,
          isMain: info?.isMain ?? false,
        }),
      }),
    ]);
  });
