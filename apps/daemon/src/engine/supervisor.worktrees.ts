import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { DomainEvent, type SessionId, TurnItem, Worktree } from "@polaris/protocol";
import { Effect } from "effect";
import { worktreeIdFor } from "./decider.ts";
import type { EngineRuntime } from "./runtime.ts";

/**
 * A Harness's command with its directory resolved once, as it is first seen: a later symlink or
 * deletion can't change where it ran (V-87). `seen` is the item's previous update.
 */
export const withRealCwd = (
  item: TurnItem,
  seen: TurnItem | undefined
): Effect.Effect<TurnItem> => {
  if (!TurnItem.guards.CommandExecution(item) || item.origin === "user")
    return Effect.succeed(item);

  const known =
    seen !== undefined && TurnItem.guards.CommandExecution(seen) && seen.cwd === item.cwd
      ? seen.realCwd
      : undefined;

  const resolveCwd = async () => {
    try {
      return isAbsolute(item.cwd) ? await realpath(item.cwd) : null;
    } catch {
      return null;
    }
  };

  const resolved = known !== undefined ? Effect.succeed(known) : Effect.promise(resolveCwd);

  return Effect.map(resolved, (realCwd) =>
    TurnItem.cases.CommandExecution.make({ ...item, realCwd })
  );
};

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
