/**
 * A `sessions start` from its input to its command: placed against the known Worktrees; on a
 * Worktree not yet recorded, authorized first, then that one Workspace's worktrees recorded once.
 */
import {
  type AgentSession,
  type Command,
  type NotFound,
  NotGranted,
  SessionId,
  SessionPlacement,
  type Workspace,
  type WorkspaceId,
} from "@polaris/protocol";
import { Deferred, Effect, Predicate, Result } from "effect";
import type { Engine } from "../../engine/Engine.ts";
import type { EventStore } from "../../store/EventStore.ts";
import { SUBAGENT_CREATION_REFUSAL } from "../../subagents/admission.ts";
import type { Checkout, CheckoutProbe } from "./checkout.ts";
import { sessionStartCommand, type SessionDefaultsFor, type StartInput } from "./control.ts";
import { type PlacedStart, placeStart, type Probed, type StartRefusal } from "./placement.ts";

export type StartEngine = Pick<Engine["Service"], "dispatch"> &
  Partial<Pick<Engine["Service"], "detectWorktrees" | "authorizeSessionAction">> & {
    readonly onDetectionJoined?: Effect.Effect<void>;
  };

export interface PreparedStart {
  readonly command: Command;
  readonly where: string;
  /** The Grant for this start was already asked for, before recording worktrees. */
  readonly authorized: boolean;
}

type Detect = NonNullable<StartEngine["detectWorktrees"]>;

/** Detections in flight per Engine and Workspace: concurrent misses share one `git worktree list`. */
const flights = new WeakMap<Detect, Map<WorkspaceId, Deferred.Deferred<void>>>();

export const detectOnce = (detect: Detect, workspace: Workspace, onJoin = Effect.void) =>
  Effect.suspend(() => {
    const running = flights.get(detect) ?? new Map<WorkspaceId, Deferred.Deferred<void>>();

    flights.set(detect, running);
    const current = running.get(workspace.id);

    if (current !== undefined) return onJoin.pipe(Effect.andThen(Deferred.await(current)));
    const done = Deferred.makeUnsafe<void>();

    running.set(workspace.id, done);

    return detect(workspace).pipe(
      Effect.ignore,
      Effect.ensuring(
        Effect.suspend(() => {
          running.delete(workspace.id);

          return Deferred.succeed(done, undefined);
        })
      )
    );
  });

const probeInput = (probe: CheckoutProbe, input: typeof StartInput.Type) =>
  Effect.gen(function* () {
    const path =
      input.placement !== undefined && Predicate.isTagged(input.placement, "ExistingWorktree")
        ? yield* probe(input.placement.path)
        : null;

    const cwd = input.cwd === undefined ? null : yield* probe(input.cwd);

    return { path, cwd } satisfies Probed;
  });

/** The placement a provisional command asks the Grant for: the path the input named. */
const askedPlacement = (input: typeof StartInput.Type, cwd: Checkout | null | undefined) =>
  input.placement ??
  (cwd == null
    ? SessionPlacement.cases.InPlace.make({})
    : SessionPlacement.cases.ExistingWorktree.make({ path: cwd.toplevel }));

export const prepareStart = (
  store: EventStore["Service"],
  engine: StartEngine,
  probe: CheckoutProbe,
  defaults: SessionDefaultsFor,
  caller: SessionId,
  own: AgentSession,
  asked: typeof StartInput.Type
): Effect.Effect<PreparedStart, StartRefusal | NotGranted | NotFound> =>
  Effect.gen(function* () {
    if (own.subagent !== undefined)
      return yield* new NotGranted({
        what: "session_control:start",
        needed: null,
        reason: SUBAGENT_CREATION_REFUSAL,
      });

    const input = {
      ...asked,
      sessionId: asked.sessionId ?? SessionId.make(`session_${crypto.randomUUID()}`),
    };

    const probed = yield* probeInput(probe, input);
    const first = placeStart(yield* store.model, own, input, probed);

    const command = (start: PlacedStart) =>
      sessionStartCommand(
        own,
        { ...input, workspaceId: start.workspaceId, placement: start.placement },
        defaults
      );

    if (Result.isSuccess(first))
      return { command: command(first.success), where: first.success.where, authorized: false };
    const { detectIn } = first.failure;
    const workspace = detectIn === null ? undefined : (yield* store.model).workspaces.get(detectIn);
    const { detectWorktrees, authorizeSessionAction } = engine;

    if (
      workspace === undefined ||
      detectWorktrees === undefined ||
      authorizeSessionAction === undefined
    )
      return yield* first.failure;

    // Ask for the Grant before any git runs or anything is recorded for this start.
    const provisional = sessionStartCommand(
      own,
      { ...input, workspaceId: workspace.id, placement: askedPlacement(input, probed.cwd) },
      defaults
    );

    yield* authorizeSessionAction(caller, { rpc: "dispatch", command: provisional });
    yield* detectOnce(detectWorktrees, workspace, engine.onDetectionJoined);
    const second = placeStart(yield* store.model, own, input, probed);

    if (Result.isFailure(second)) return yield* second.failure;

    return {
      command: command(second.success),
      where: second.success.where,
      authorized: second.success.workspaceId === workspace.id,
    };
  });
