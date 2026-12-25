/**
 * The Daemon's side of an Inspection (ADR 0119): it starts the Inspector's session when a Claim
 * is held, releases the Claim when the Inspector is lost, and closes a session whose
 * Inspection is over. Everything is derived from the folds; no Lead Turn is involved.
 */
import {
  AgentSession,
  type Attempt,
  CommandId,
  CommandRejected,
  type Constellation,
  ConstellationCommand,
  type ConstellationId,
  type Inspection,
  inspecting,
  type SessionId,
} from "@polaris/protocol";
import { Clock, Context, Effect, Layer, Predicate, Scope, Struct } from "effect";
import { decideSession } from "../../engine/session.ts";
import { inspectorRefusal } from "../../engine/supervisor.inspector.ts";
import { driverCapabilities } from "../../harness/registry.ts";
import { daybreakFinding } from "../daybreak.ts";
import { selectWorker } from "../../harness/constellation/index.ts";
import { pickCelestial } from "../../store/celestial.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { ReadModel, SessionRecord } from "../../store/model.ts";
import { endChildWork } from "../../subagents/spawn/lifetime.ts";
import { ConstellationHarness } from "../composition/attachments.ts";
import { BUILT_IN } from "../composition/prepare.ts";
import { ConstellationDefaultsPath, getDefaults } from "../defaults.ts";
import { ConstellationSessionEffects } from "../delivery/inputs.ts";
import { commitJournal } from "../delivery/journal.ts";
import { newTurn, startedTurn } from "../delivery/turns.ts";
import { ConstellationOwner } from "../runtime.ts";
import { ConstellationBranchStatus } from "../transfers/branches.ts";
import { prepareInspectorBrief } from "./brief.ts";
import { InspectionCheckouts } from "./checkout.ts";
import { claimDiff } from "./diff.ts";
import { fenced } from "./fence.ts";
import { remoteHeadDeadline } from "./wake.ts";
import { heldSendBack } from "./decide.ts";
import type { Constellations } from "../service.ts";

export interface InspectionRunnerService {
  /** Bring one Constellation's Inspectors in line with its folded Inspections. */
  readonly refresh: (
    id: ConstellationId,
    command?: Constellations["Service"]["command"]
  ) => Effect.Effect<void>;
}

/** Delivery calls this on every graph and Turn event; without the layer nothing is inspected. */
export class InspectionRunner extends Context.Reference<InspectionRunnerService>(
  "polaris/daemon/constellation/InspectionRunner",
  { defaultValue: () => ({ refresh: () => Effect.void }) }
) {}

const START_HELD = Symbol("Inspection start held by Pause");

const startId = (inspection: Inspection) => CommandId.make(`${inspection.id}:start`);

const held = (model: ReadModel, id: ConstellationId, attemptId: Attempt["id"], key: string) => {
  const attempt = model.constellations.get(id)?.graph.attempts.find((a) => a.id === attemptId);

  return attempt !== undefined && inspecting(attempt) && attempt.inspection?.id === key;
};

const working = (session: SessionRecord | undefined) =>
  session?.turns.some((t) => t.status === "working") === true;

/** The Inspector's session settings; its checkout is assigned before the session is created. */
const inspectorSession = Effect.fnUntraced(function* (
  graph: Constellation,
  attempt: Attempt,
  inspection: Inspection,
  model: ReadModel,
  defaultsPath: string
) {
  const lead = model.sessions.get(graph.leadSessionId)?.session;

  const defaults = yield* getDefaults.pipe(
    Effect.provideService(ConstellationDefaultsPath, defaultsPath)
  );

  const at = new Date().toISOString();

  return new AgentSession({
    id: inspection.sessionId,
    workspaceId: graph.workspaceId,
    ...selectWorker(null, null, graph.settings.inspector ?? defaults.inspector, lead ?? BUILT_IN),
    cwd: lead?.cwd ?? "",
    worktreeId: null,
    title: `${attempt.taskId} · inspection`,
    state: "dormant",
    // The Supervisor opens an Inspector read-only whatever this says (supervisor.inspector.ts).
    permissionMode: "plan",
    celestial: pickCelestial(model.sessions.values(), {
      id: inspection.sessionId,
      workspaceId: graph.workspaceId,
    }),
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 0,
    contextUsage: null,
    lastError: null,
    worker: { constellationId: graph.id, role: "inspector" },
    createdAt: at,
    updatedAt: at,
  });
});

const make = Effect.gen(function* () {
  const branches = yield* ConstellationBranchStatus;
  const checkouts = yield* InspectionCheckouts;
  const store = yield* EventStore;
  const owner = yield* ConstellationOwner;
  const effects = yield* ConstellationSessionEffects;
  const harness = yield* ConstellationHarness;
  const scope = yield* Scope.Scope;
  // Read where the runner is built: its start jobs run forked, outside the caller's context.
  const defaultsPath = yield* ConstellationDefaultsPath;
  const starting = new Set<string>();
  const closing = new Set<SessionId>();

  const lost = (id: ConstellationId, attempt: Attempt, inspection: Inspection, reason: string) =>
    // Fenced: a verdict mid-merge commits first, and this release then finds nothing pending.
    fenced(
      store,
      id,
      commitJournal(id, {
        type: "inspectionLost",
        attemptId: attempt.id,
        inspectionId: inspection.id,
        reason,
      })
    ).pipe(
      Effect.provideService(EventStore, store),
      Effect.provideService(ConstellationOwner, owner),
      Effect.asVoid,
      Effect.catchCause((cause) => Effect.logError("Inspection could not be released", cause))
    );

  /** Create the session, then commit its first Turn while the Inspection still holds the Claim. */
  const start = Effect.fnUntraced(function* (
    graph: Constellation,
    attempt: Attempt,
    inspection: Inspection
  ) {
    const task = graph.tasks.find((t) => t.id === attempt.taskId);
    const claim = attempt.claim;

    if (task === undefined || claim === null) return "no Claim to read";

    const candidate = yield* inspectorSession(
      graph,
      attempt,
      inspection,
      yield* store.model,
      defaultsPath
    );

    // A Harness that can't hold an Inspector to its checkout never gets the session.
    const refusal =
      daybreakFinding(candidate) ??
      inspectorRefusal(driverCapabilities(candidate.harness), candidate.harness);

    if (refusal !== null) return refusal.message;

    if (!(yield* harness.probe())) return "the Polaris MCP endpoint did not answer";

    if (candidate.cwd === "") return "the Lead's repository is unavailable";

    const checkout = yield* checkouts.open(candidate.cwd, inspection).pipe(
      Effect.match({
        onFailure: (error) => ({ error: error.message }),
        onSuccess: (cwd) => ({ cwd }),
      })
    );

    if ("error" in checkout) return `its Claim checkout could not be opened: ${checkout.error}`;
    const { cwd } = checkout;
    const session = new AgentSession(Struct.assign(candidate, { cwd }));

    yield* store.commit({
      commandId: CommandId.make(`${inspection.id}:session`),
      decide: (current) =>
        Effect.succeed(
          current.sessions.has(session.id)
            ? []
            : decideSession(undefined, { type: "session.fork", session }).events
        ),
    });

    const render = yield* prepareInspectorBrief(
      store,
      graph,
      attempt,
      claim,
      inspection,
      cwd,
      yield* claimDiff(session.cwd, attempt.base, claim.head)
    );

    const refused = new CommandRejected({
      commandId: startId(inspection),
      reason: "The Inspection cannot start a Turn",
    });

    const paused = new CommandRejected({
      commandId: startId(inspection),
      reason: "The Inspection is paused",
    });

    const result = yield* store
      .commit({
        recordRejection: false,
        internalReceipt: "startup",
        commandId: startId(inspection),
        decide: (current, protect) =>
          Effect.gen(function* () {
            const record = current.sessions.get(session.id);
            const constellation = current.constellations.get(graph.id);
            const currentTask = constellation?.graph.tasks.find((t) => t.id === task.id);

            if (constellation?.graph.state === "paused") return yield* paused;

            if (
              record === undefined ||
              constellation === undefined ||
              currentTask === undefined ||
              !held(current, graph.id, attempt.id, inspection.id)
            )
              return yield* refused;

            const prompt = yield* render(constellation, currentTask, protect);

            const decision = decideSession(record, {
              type: "turn.send",
              turn: newTurn(
                record.session,
                prompt,
                new Date().toISOString(),
                `${inspection.id}:start`
              ),
            });

            if (decision.rejection !== null || startedTurn(decision.events) === undefined)
              return yield* refused;

            return decision.events;
          }),
      })
      .pipe(
        Effect.catchTag("CommandRejected", (error) =>
          Effect.succeed(error.reason === paused.reason ? START_HELD : null)
        )
      );

    if (result === START_HELD) return START_HELD;

    // A refused start is an Inspection already over, or a session that can't take a Turn.
    if (result === null)
      return held(yield* store.model, graph.id, attempt.id, inspection.id)
        ? "its session could not start a Turn"
        : null;

    const turn = Predicate.isTagged(result, "Committed")
      ? startedTurn(result.envelopes.map((e) => e.event))
      : undefined;

    if (turn !== undefined) yield* effects.runTurn(turn, turn.prompt);

    return null;
  });

  const ensureStarted = Effect.fnUntraced(function* (
    graph: Constellation,
    attempt: Attempt,
    inspection: Inspection
  ): Effect.fn.Return<void> {
    if (starting.has(inspection.id)) return;
    starting.add(inspection.id);

    yield* start(graph, attempt, inspection).pipe(
      Effect.catchCause((cause) =>
        Effect.as(Effect.logError("Inspector did not start", cause), "its session failed to start")
      ),
      Effect.ensuring(Effect.sync(() => starting.delete(inspection.id))),
      Effect.flatMap((reason) =>
        reason === START_HELD
          ? Effect.gen(function* () {
              const latest = (yield* store.model).constellations.get(graph.id)?.graph;
              const current = latest?.attempts.find((a) => a.id === attempt.id);

              if (latest?.state === "running" && current?.inspection?.id === inspection.id)
                yield* reconcile(latest, current, current.inspection);
            })
          : reason === null
            ? Effect.void
            : lost(graph.id, attempt, inspection, reason)
      ),
      Effect.forkIn(scope)
    );
  });

  /** An Inspector whose Inspection is over: stop its Turn, then archive its session. */
  const close = Effect.fnUntraced(function* (graph: Constellation, session: SessionRecord) {
    const id = session.session.id;

    if (working(session)) {
      if (closing.has(id)) return;
      closing.add(id);
      yield* effects.interrupt(id);

      return;
    }

    closing.delete(id);

    yield* store
      .commit({
        commandId: null,
        decide: (current) => {
          const record = current.sessions.get(id);

          if (record === undefined || working(record)) return Effect.succeed([]);
          const at = new Date().toISOString();
          const archived = decideSession(record, { type: "session.archive", at });

          return Effect.succeed(
            archived.rejection === null
              ? [...archived.events, ...endChildWork(current, id, at)]
              : []
          );
        },
      })
      .pipe(Effect.andThen(effects.retire(id)));

    const repo = (yield* store.model).sessions.get(graph.leadSessionId)?.session.cwd;

    if (repo !== undefined)
      yield* checkouts
        .release(repo, session.session.cwd, id)
        .pipe(
          Effect.catchTag("ConstellationTransferError", (error) =>
            Effect.logWarning("Could not remove the Inspection checkout", error.message)
          )
        );
  });

  const reconcile = Effect.fnUntraced(function* (
    graph: Constellation,
    attempt: Attempt,
    inspection: Inspection
  ) {
    const session = (yield* store.model).sessions.get(inspection.sessionId);

    const over = graph.state === "completed" || graph.state === "archived";

    if (over || !inspecting(attempt)) {
      if (session !== undefined && session.session.state !== "archived")
        yield* close(graph, session);

      return;
    }

    if (graph.state === "paused" || starting.has(inspection.id)) return;

    if (!(yield* store.hasCommandReceipt(startId(inspection)))) {
      // A remote worker's commits arrive after its Claim: nothing is judged before they do.
      if (attempt.hostId === graph.hostId || (yield* branches.read(graph)).has(attempt.id))
        yield* ensureStarted(graph, attempt, inspection);
      else if ((yield* Clock.currentTimeMillis) >= remoteHeadDeadline(inspection))
        yield* lost(
          graph.id,
          attempt,
          inspection,
          `its commit ${inspection.head} never reached this host`
        );

      return;
    }

    // Started, its Turn over, and still no verdict: the Claim goes to the Lead.
    if (!working(session))
      yield* lost(
        graph.id,
        attempt,
        inspection,
        session?.session.state === "failed"
          ? (session.session.lastError ?? "its Harness failed")
          : "its Turn ended without a verdict"
      );
  });

  const resumeVerdict = Effect.fnUntraced(function* (
    graph: Constellation,
    attempt: Attempt,
    command: Constellations["Service"]["command"]
  ) {
    const inspection = heldSendBack(attempt);

    if (graph.state !== "running" || inspection?.reason == null || starting.has(inspection.id))
      return;
    starting.add(inspection.id);
    yield* command(
      { kind: "session", sessionId: inspection.sessionId },
      CommandId.make(`${inspection.id}:resume-send-back:${graph.revision}`),
      ConstellationCommand.cases.Inspect.make({
        constellationId: graph.id,
        attemptId: attempt.id,
        inspectionId: inspection.id,
        verdict: "send_back",
        reason: inspection.reason,
      })
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Held Inspection verdict could not be applied", cause)
      ),
      Effect.ensuring(Effect.sync(() => starting.delete(inspection.id))),
      Effect.forkIn(scope)
    );
  });

  /** Inspectors a newer Claim replaced: no Attempt names them, so their Turn is stopped here. */
  const closeReplaced = Effect.fnUntraced(function* (graph: Constellation) {
    const named = new Set(graph.attempts.map((a) => a.inspection?.sessionId));

    for (const session of (yield* store.model).sessions.values())
      if (
        session.session.worker?.constellationId === graph.id &&
        session.session.worker.role === "inspector" &&
        session.session.state !== "archived" &&
        !named.has(session.session.id)
      )
        yield* close(graph, session);
  });

  // No span: every delivery pass runs this, and most change nothing (ENG-1333).
  const refresh = Effect.fnUntraced(function* (
    id: ConstellationId,
    command?: Constellations["Service"]["command"]
  ) {
    const graph = (yield* store.model).constellations.get(id)?.graph;

    if (graph === undefined || graph.hostId !== owner) return;

    for (const attempt of graph.attempts) {
      if (attempt.inspection != null) yield* reconcile(graph, attempt, attempt.inspection);

      if (command !== undefined) yield* resumeVerdict(graph, attempt, command);
    }

    yield* closeReplaced(graph);
  });

  return {
    refresh: (id, command) =>
      refresh(id, command).pipe(
        Effect.catchCause((cause) => Effect.logError("Inspection refresh failed", cause))
      ),
  } satisfies InspectionRunnerService;
});

/** The runner over the store, the session effects and the attributed Logbook. */
export const inspectionRunnerLayer = Layer.effect(InspectionRunner, make);
