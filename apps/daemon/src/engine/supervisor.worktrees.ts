import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { DomainEvent, type SessionId, type TurnId, TurnItem, Worktree } from "@polaris/protocol";
import { Effect } from "effect";
import type { ServiceError } from "../services.ts";
import type { ReadModel } from "../store/model.ts";
import type { Kept } from "./commandCode.ts";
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

interface RanItem {
  readonly sessionId: SessionId;
  readonly turnId: TurnId;
  readonly item: TurnItem;
}

/** Whether a Turn's commands can be a Constellation's checks: its worker's, or its Lead's. */
export const ranForConstellation = (
  model: ReadModel,
  { sessionId, turnId }: Pick<RanItem, "sessionId" | "turnId">
) =>
  model.sessions.get(sessionId)?.turns.find((turn) => turn.id === turnId)?.workerAttemptId !=
    null ||
  [...model.constellations.values()].some(({ graph }) => graph.leadSessionId === sessionId);

/** What a Constellation's commands ran on (ADR 0011), loaded with the first of them. */
export const commandCodes = (rt: EngineRuntime["Service"]) => {
  const load = async () => {
    const { CommandCodes, recordLate } = await import("./commandCode.ts");

    return { codes: new CommandCodes(), recordLate };
  };

  let loading: ReturnType<typeof load> | undefined;
  const loaded = Effect.promise(() => (loading ??= load()));

  const isCheck = (model: ReadModel, of: RanItem) =>
    TurnItem.guards.CommandExecution(of.item) && ranForConstellation(model, of);

  return {
    seen: (model: ReadModel, of: RanItem) =>
      isCheck(model, of)
        ? Effect.flatMap(loaded, ({ codes }) => codes.seen(model, of))
        : Effect.void,
    /** Records `kept`, the completed item as the log keeps it, with its code; again when that is late. */
    complete: Effect.fnUntraced(function* <A>(
      model: ReadModel,
      of: RanItem,
      kept: Kept,
      record: (item: TurnItem) => Effect.Effect<A, ServiceError>
    ) {
      if (!isCheck(model, of)) return void (yield* record(kept.item));
      const { codes, recordLate } = yield* loaded;
      const { item, late } = yield* codes.completed(model, of, kept);
      yield* record(item);

      if (late !== null) yield* recordLate(rt, late, record);
    }),
  };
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
