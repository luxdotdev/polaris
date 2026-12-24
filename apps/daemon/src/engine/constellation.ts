import { expireOnSettlement } from "../constellation/heldMessages.ts";
import { stopLeadGates } from "../constellation/handover/gates.ts";
import {
  type Attempt,
  Constellation,
  ConstellationCommand,
  ConstellationEvent,
  DomainEvent,
  NotificationItem,
  SetConstellationStateAction,
  type ConstellationState,
} from "@polaris/protocol";
import { Match, Predicate } from "effect";
import { createMachine, isUnhandled, transition, types } from "xstate";
import { boundAgentText } from "../constellation/agentText.ts";
import { claim, currentAttempt, dispatch, review } from "../constellation/attempts.ts";
import { blockAttempt } from "../constellation/blocked.ts";
import { finding, GraphDecision, refusal } from "../constellation/decision.ts";
import { inspect } from "../constellation/inspection/decide.ts";
import { note } from "../constellation/logbook/note.ts";
import {
  answer,
  ask,
  leadAsk,
  escalate,
  withQuestionId,
  message,
  navigatorHandlesQuestion,
} from "../constellation/messages.ts";
import { advanceLoops, loopAction } from "../constellation/loop/decide.ts";
import { finalAccepted } from "../constellation/final.ts";
import { plan, taskRef, validateProposedIds, validateQuestionId } from "../constellation/plan.ts";
import { activeAttempt, latestAttempt } from "../constellation/projections.ts";
import { promote } from "../constellation/promote.ts";
import { isOwnerBinding, userPauseRefusal } from "../constellation/userPause.ts";
import { sameSweep } from "../constellation/sweeps/index.ts";
import {
  foldConstellation,
  questionKey,
  type ConstellationRecord,
} from "../store/constellation.ts";
import type { ConstellationContext, GraphCommand } from "./constellation.inputs.ts";
import { confinedLeadRefusal, leadAsPairRefusal } from "../constellation/sweeps/leadConfinement.ts";

export const constellationMachine = createMachine({
  id: "constellation",
  schemas: {
    events: {
      Dispatch: types<Record<string, never>>(),
      Pause: types<{ by: "lead" | "user" }>(),
      Resume: types<Record<string, never>>(),
      Complete: types<Record<string, never>>(),
      Archive: types<Record<string, never>>(),
      Mutate: types<Record<string, never>>(),
      HandOver: types<Record<string, never>>(),
    },
  },
  initial: "planning",
  states: {
    planning: {
      on: {
        Dispatch: () => ({ target: "running" }),
        Resume: () => ({ target: "running" }),
        Mutate: () => ({}),
        HandOver: () => ({}),
      },
    },
    running: {
      on: {
        Dispatch: () => ({}),
        Pause: () => ({ target: "paused" }),
        Complete: () => ({ target: "completed" }),
        Mutate: () => ({}),
        HandOver: () => ({}),
      },
    },
    paused: {
      on: {
        Pause: ({ event }) => (event.by === "user" ? {} : undefined),
        Resume: () => ({ target: "running" }),
        Complete: () => ({ target: "completed" }),
        Mutate: () => ({}),
        HandOver: () => ({}),
      },
    },
    completed: { on: { Archive: () => ({ target: "archived" }) } },
    archived: {},
  },
});

export type LifecycleInput = Parameters<typeof constellationMachine.transition>[1];

export const constellationTransition = (
  state: ConstellationState,
  input: LifecycleInput
): ConstellationState | null => {
  const snapshot = constellationMachine.resolveState({ value: state });
  const result = transition(constellationMachine, snapshot, input);

  if (isUnhandled(snapshot, result)) return null;

  return result[0].value;
};

/** A closed Constellation's refusal names it and points its Lead at the next one. */
const refuseLifecycle = (d: GraphDecision, input: LifecycleInput) => {
  const { name, state } = d.record.graph;
  const start = "start a new Constellation with plan start { name }";

  if (state === "archived")
    d.reject(
      "E-ARCHIVED",
      `Constellation "${name}" is archived`,
      `Its tools are closed; ${start}. status still reads it.`
    );
  else if (state === "completed")
    d.reject(
      "E-COMPLETED",
      `Constellation "${name}" is completed`,
      `Archive it with set_state, or ${start}.`
    );
  else
    d.reject(
      "E-STATE",
      `Cannot ${input.type} a ${state} Constellation`,
      "Use a lifecycle action available in the current state."
    );
};

const lifecycle = (d: GraphDecision, input: LifecycleInput) => {
  const state = constellationTransition(d.record.graph.state, input);

  if (state === null) refuseLifecycle(d, input);
  else if (state !== d.record.graph.state)
    d.emit(ConstellationEvent.cases.ConstellationStateChanged.make({ ...d.fields(), state }));
};

const progress = (
  d: GraphDecision,
  command: Extract<ConstellationCommand, { _tag: "WorkerProgress" }>,
  attempt: import("@polaris/protocol").Attempt
) => {
  if (command.completed !== null && command.total !== null && command.completed > command.total)
    d.reject("E-PROGRESS", "Completed work exceeds the total", "Provide completed ≤ total.");
  else
    d.emit(
      ConstellationEvent.cases.AttemptProgressed.make({
        ...d.fields(),
        attemptId: attempt.id,
        attemptRevision: attempt.revision + 1,
        note: command.note,
        completed: command.completed,
        total: command.total,
        waiting: command.waiting,
      })
    );
};

/** Record a worker's proposal; its ids follow plan's rule (ENG-1293). */
const propose = (
  d: GraphDecision,
  command: Extract<ConstellationCommand, { _tag: "WorkerPropose" }>,
  attempt: import("@polaris/protocol").Attempt
) => {
  validateProposedIds(d, command.task);

  // Only plan declares paired Sweeps, so accepting a swept proposal is always refused.
  if (command.task.sweep != null)
    d.reject(
      "E-SWEEP-PROPOSAL",
      `Proposed Task ${taskRef(command.task.id)} declares paired Sweeps`,
      "Propose it without sweep; the Lead declares a review Task with plan."
    );

  if (d.findings.length > 0) return;
  const fields = d.fields();
  const proposalId = `${fields.constellationId}:${fields.revision}:proposal`;
  d.emit(
    ConstellationEvent.cases.TaskProposed.make({
      ...fields,
      proposalId,
      by: attempt.id,
      task: command.task,
    })
  );
  d.notify(NotificationItem.cases.Proposal.make({ attemptId: attempt.id, proposalId }));
};

const askAsWorker = (d: GraphDecision, command: GraphCommand<"WorkerAsk">, attempt: Attempt) => {
  const question = withQuestionId(d.record, attempt.id, command.question);

  // Only an id the worker chose can break the rule: Polaris minted any other.
  if (question === command.question && !validateQuestionId(d, question.id)) return;

  if (d.record.questions.has(questionKey(attempt.id, question.id)))
    d.reject(
      "E-QUESTION-EXISTS",
      `Question ${question.id} already exists`,
      "Ask without an id; Polaris gives it the next free one."
    );
  else ask(d, attempt.id, question);
};

const worker = (
  d: GraphDecision,
  command: Extract<ConstellationCommand, { attemptId: string }>
) => {
  const attempt = currentAttempt(
    d,
    command.attemptId,
    undefined,
    Match.value(command).pipe(
      Match.tag("WorkerBlock", () => "E-BLOCK-STATE"),
      Match.tag("WorkerClaim", () => "E-CLAIM-STATE"),
      Match.orElse(() => "E-SETTLED")
    )
  );

  if (attempt === undefined) return;

  if (d.ctx.binding.kind !== "session" || d.ctx.binding.sessionId !== attempt.sessionId) {
    d.reject(
      "E-AUTHORITY",
      "The worker binding does not own this Attempt",
      "Use the worker's bound tools."
    );

    return;
  }

  if (Predicate.isTagged(command, "WorkerClaim")) {
    claim(d, command, attempt);

    return;
  }

  if (Predicate.isTagged(command, "WorkerBlock")) {
    blockAttempt(d, command, attempt);
  } else if (Predicate.isTagged(command, "WorkerAsk")) {
    askAsWorker(d, command, attempt);
  } else if (Predicate.isTagged(command, "WorkerProgress")) {
    progress(d, command, attempt);
  } else if (Predicate.isTagged(command, "WorkerPropose")) {
    propose(d, command, attempt);
  } else if (Predicate.isTagged(command, "WorkerMessage")) {
    const to = latestAttempt(d.record.graph, command.to);
    const review = sameSweep(d.record.graph, attempt.taskId, command.to);

    if (review !== null)
      d.reject(
        "E-SWEEP-INDEPENDENT",
        `${attempt.taskId} and ${command.to} sweep independently for ${review}`,
        "Record what you find with the Sweep tools; ask the Lead when you need a decision."
      );
    else if (to === undefined || !activeAttempt(to))
      d.reject(
        "E-TARGET",
        `Task ${command.to} has no active worker`,
        "Choose an active peer from status."
      );
    else
      d.emit(
        ConstellationEvent.cases.PeerMessage.make({
          ...d.fields(),
          from: attempt.id,
          to: to.id,
          text: command.text,
        })
      );
  }
};

const cancelHandover = (d: GraphDecision) => {
  if (d.findings.length === 0 && d.record.handoverRequest !== null)
    d.emit(
      ConstellationEvent.cases.LeadHandoverCancelled.make({
        ...d.fields(),
        requestId: d.record.handoverRequest.requestId,
        reason: "Constellation stopped",
      })
    );
};

const complete = (d: GraphDecision) => {
  lifecycle(d, { type: "Complete" });
  cancelHandover(d);
};

/** What every accepted command implies: Loop Rounds, Gate promotion, and the final Task's end. */
const settle = (d: GraphDecision) => {
  advanceLoops(d);
  promote(d);

  // Accepting the final Task ends the Constellation as set_state Complete does (ENG-1226).
  if (
    finalAccepted(d) &&
    constellationTransition(d.record.graph.state, { type: "Complete" }) !== null
  )
    complete(d);
};

/** Records who paused it, which decides who resumes it. */
const pause = (d: GraphDecision) => {
  const graph = d.record.graph;
  const by = isOwnerBinding(d.ctx.binding) ? "user" : "lead";
  const input = { type: "Pause", by } as const;
  const state = constellationTransition(graph.state, input);

  if (state === null) refuseLifecycle(d, input);
  else if (state !== graph.state || by !== graph.pausedBy)
    d.emit(ConstellationEvent.cases.ConstellationStateChanged.make({ ...d.fields(), state, by }));
};

/** Resume and Complete both end a pause: a session is refused the user's (V-413, V-520). */
const endPause = (d: GraphDecision, end: () => void) => {
  const refused = userPauseRefusal(d.record.graph, d.ctx.binding);

  if (refused === null) end();
  else d.reject(refused.code, refused.message, refused.fix);
};

const setState = (
  d: GraphDecision,
  command: Extract<ConstellationCommand, { _tag: "SetState" }>
) => {
  if (d.ctx.binding.kind === "user" && !isOwnerBinding(d.ctx.binding))
    return d.reject(
      "E-AUTHORITY",
      "A Teammate cannot change a Constellation's state",
      "Ask the user to change its state from the Constellation view."
    );

  SetConstellationStateAction.match(command.action, {
    Pause: () => pause(d),
    Resume: () => endPause(d, () => lifecycle(d, { type: "Resume" })),
    Complete: () => endPause(d, () => complete(d)),
    Archive: () => {
      lifecycle(d, { type: "Archive" });
      cancelHandover(d);
    },
    HandOver: ({ summary, interrupt, selection }) => {
      lifecycle(d, { type: "HandOver" });

      if (d.ctx.handoverDeferred === true) {
        const fields = d.fields();
        d.emit(
          ConstellationEvent.cases.LeadHandoverRequested.make({
            ...fields,
            requestId: `${fields.constellationId}:${fields.revision}:handover`,
            from: d.record.graph.leadSessionId,
            summary,
            interrupt,
            selection,
          })
        );

        return;
      }

      const to = d.ctx.newLeadSessionId;

      if (
        to === null ||
        to === d.record.graph.leadSessionId ||
        d.ctx.occupiedSessions.has(to) ||
        d.record.graph.attempts.some((a) => a.sessionId === to && activeAttempt(a))
      )
        d.reject(
          "E-LEAD",
          "Handover needs a fresh Lead session",
          "Prepare a fresh session in the same Workspace."
        );

      if (d.findings.length === 0 && to !== null) {
        stopLeadGates(d);
        d.emit(
          ConstellationEvent.cases.LeadChanged.make({
            ...d.fields(),
            from: d.record.graph.leadSessionId,
            to,
            summary,
          })
        );
      }
    },
  });
};

/** Records the lead target the runtime read from git; the same target again changes nothing. */
const retarget = (d: GraphDecision) => {
  const target = d.ctx.leadTarget;
  const { leadBranch, leadCheckout } = d.record.graph;

  if (target === undefined) {
    d.reject(
      "E-RETARGET",
      "The lead target could not be read from git",
      "Retarget from the Lead's Host, with a branch, a checkout, or both."
    );

    return;
  }

  if (
    target.branch === leadBranch &&
    (target.checkout === null || target.checkout === leadCheckout)
  )
    return;

  d.emit(
    ConstellationEvent.cases.LeadTargetChanged.make({
      ...d.fields(),
      branch: target.branch,
      leadCheckout: target.checkout,
      unmerged: target.unmerged,
    })
  );
};

/** The attached Navigator may message the Lead or hand it over, and nothing else (ADR 0124). */
const navigatorSteers = (
  command: ConstellationCommand,
  ctx: ConstellationContext,
  graph: Constellation
) =>
  ((Predicate.isTagged(command, "Message") && Predicate.isTagged(command.target, "Lead")) ||
    (Predicate.isTagged(command, "SetState") && Predicate.isTagged(command.action, "HandOver"))) &&
  ctx.binding.kind === "session" &&
  ctx.binding.sessionId === graph.navigatorSessionId;

const initial = (command: ConstellationCommand, ctx: ConstellationContext) => {
  if (!Predicate.isTagged(command, "Plan") || command.start === undefined) return undefined;

  return foldConstellation(
    undefined,
    ConstellationEvent.cases.ConstellationStarted.make({
      constellationId: command.constellationId,
      revision: 0,
      constellation: new Constellation({
        id: command.constellationId,
        workspaceId: command.start.workspaceId,
        hostId: ctx.hostId,
        leadSessionId: command.start.leadSessionId,
        leadBranch: ctx.leadBranch,
        name: command.start.name,
        state: "planning",
        revision: 0,
        settings: command.start.settings ?? ctx.defaults,
        tasks: [],
        attempts: [],
        pendingNotifications: [],
        createdAt: ctx.now,
        updatedAt: ctx.now,
      }),
    }),
    ctx.now
  );
};

export interface ConstellationDecision {
  readonly events: ReadonlyArray<DomainEvent>;
  readonly rejection: ReturnType<typeof refusal> | null;
}

const existingStart = (
  d: GraphDecision,
  record: ConstellationRecord | undefined,
  command: ConstellationCommand
) => {
  if (record !== undefined && Predicate.isTagged(command, "Plan") && command.start !== undefined)
    d.reject("E-EXISTS", "The Constellation already exists", "Plan without start.");
};

/** V-422: before any revision or state check, so a hidden target reveals nothing. */
const confineLead = (
  d: GraphDecision,
  record: ConstellationRecord | undefined,
  command: ConstellationCommand
) => {
  if (record === undefined || d.findings.length > 0) return;

  const refusal =
    confinedLeadRefusal(record, command, d.ctx.binding) ?? leadAsPairRefusal(record, command);

  if (refusal !== null) d.reject(refusal.code, refusal.message, refusal.fix);
};

/** One atomic decision over the latest fold. No side effects, clocks, timers or actors. */
export const decideConstellation = (
  record: ConstellationRecord | undefined,
  command: ConstellationCommand,
  ctx: ConstellationContext
): ConstellationDecision => {
  const started = record === undefined ? initial(command, ctx) : record;

  if (started === undefined)
    return {
      events: [],
      rejection: refusal(record, [
        finding("E-NOT-FOUND", "The Constellation does not exist", "Start it with plan."),
      ]),
    };
  const d = new GraphDecision(started, ctx);

  existingStart(d, record, command);

  if (started.graph.hostId !== ctx.hostId)
    d.reject(
      "E-OWNER",
      "Only the Lead's Host may commit this graph",
      "Relay the command to the owning Daemon."
    );

  if (command.constellationId !== started.graph.id)
    d.reject(
      "E-NOT-FOUND",
      "The command names a different Constellation",
      "Use the current Constellation id."
    );

  const isWorker =
    Predicate.isTagged(command, "WorkerBlock") ||
    Predicate.isTagged(command, "WorkerClaim") ||
    Predicate.isTagged(command, "WorkerAsk") ||
    Predicate.isTagged(command, "WorkerProgress") ||
    Predicate.isTagged(command, "WorkerPropose") ||
    Predicate.isTagged(command, "WorkerMessage");

  // Notes, verdicts and Lead questions check their own bindings.
  if (
    !isWorker &&
    !navigatorSteers(command, ctx, started.graph) &&
    !navigatorHandlesQuestion(command, ctx, started.graph) &&
    !Predicate.isTagged(command, "Note") &&
    !Predicate.isTagged(command, "Inspect") &&
    !Predicate.isTagged(command, "LeadAsk") &&
    ctx.binding.kind !== "user" &&
    ctx.binding.sessionId !== started.graph.leadSessionId
  )
    d.reject(
      "E-AUTHORITY",
      "This command requires the current Lead or user",
      "Use a Lead binding."
    );

  confineLead(d, record, command);
  boundAgentText(d, command);

  if (d.findings.length > 0) return { events: [], rejection: refusal(record, d.findings) };

  if (record === undefined)
    d.events.push(
      ConstellationEvent.cases.ConstellationStarted.make({
        constellationId: started.graph.id,
        revision: 0,
        constellation: started.graph,
      })
    );

  if (!Predicate.isTagged(command, "SetState"))
    lifecycle(d, { type: Predicate.isTagged(command, "Dispatch") ? "Dispatch" : "Mutate" });

  if (d.findings.length === 0)
    ConstellationCommand.match(command, {
      Plan: (c) => plan(d, c),
      Dispatch: (c) => dispatch(d, c),
      Review: (c) => review(d, c),
      Answer: (c) => answer(d, c),
      LeadAsk: (c) => leadAsk(d, c),
      Escalate: (c) => escalate(d, c),
      Message: (c) => message(d, c),
      SetState: (c) => setState(d, c),
      Retarget: () => retarget(d),
      WorkerBlock: (c) => worker(d, c),
      WorkerClaim: (c) => worker(d, c),
      WorkerAsk: (c) => worker(d, c),
      WorkerProgress: (c) => worker(d, c),
      WorkerPropose: (c) => worker(d, c),
      WorkerMessage: (c) => worker(d, c),
      Note: (c) => note(d, c),
      Inspect: (c) => inspect(d, c),
      Loop: (c) => loopAction(d, c),
    });

  if (d.findings.length > 0) return { events: [], rejection: refusal(record, d.findings) };
  settle(d);
  expireOnSettlement(d);

  const resources = Predicate.isTagged(command, "Plan")
    ? command.resources.map((resource) => DomainEvent.cases.ResourceDeclared.make({ resource }))
    : [];

  return { events: [...d.events, ...resources], rejection: null };
};
