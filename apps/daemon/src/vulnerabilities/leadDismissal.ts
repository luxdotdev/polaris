/**
 * A Lead's own dismissal (ADR 0146, ENG-1623): which Lead seats the Daemon binds a session to,
 * and which Sweeps it attributes to each seat's Constellation. Read inside the commit only.
 */
import {
  BOOK_REFUSALS,
  canonicalModel,
  type Constellation,
  type ConstellationHandover,
  DomainEvent,
  type EventEnvelope,
  LeadActor,
  type SessionId,
  type Sweep,
  type SweepId,
  type VulnerabilityId,
  VulnerabilityRefused,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect } from "effect";
import type { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import {
  firstSweepOf,
  resolveVulnerability,
  type VulnerabilityBook,
} from "../store/vulnerabilities.ts";
import { samePrincipal } from "../constellation/sweeps/index.ts";
import {
  isLeadCommand,
  type LeadSeat,
  VulnerabilityCaller,
  type VulnerabilityCommand,
} from "./commands.ts";
import { pairBook } from "./pairBook.ts";
import { runningRoundVisibility } from "./seenBooks.ts";

const CLOSED: ReadonlySet<Constellation["state"]> = new Set(["completed", "archived"]);

const PROPOSE =
  "Propose it with vulnerability_record { id, proposeDismissal: { reason, note } }; the Lead or the user decides.";

/** Every session that is or ever was this Constellation's Lead, from its handover history. */
const leadSessionsOf = (
  graph: Constellation,
  handovers: ReadonlyArray<ConstellationHandover>
): ReadonlySet<SessionId> =>
  new Set([graph.leadSessionId, ...handovers.flatMap((handover) => [handover.from, handover.to])]);

/**
 * The Daemon's stamp of `sweep` on this Constellation: its pairing or Loop origin when it has one,
 * else an Attempt covering it. Any session that is or was its Lead never counts (ADR 0146).
 */
const stampedBy = (graph: Constellation, sweep: Sweep, leads: ReadonlySet<SessionId>) => {
  if (sweep.sessionId !== null && leads.has(sweep.sessionId)) return false;

  if (sweep.pairing != null) return sweep.pairing.constellationId === graph.id;

  if (sweep.loopOrigin != null) return sweep.loopOrigin.constellationId === graph.id;

  return graph.attempts.some(
    (attempt) =>
      attempt.sessionId === sweep.sessionId &&
      attempt.startedAt <= sweep.startedAt &&
      (attempt.endedAt == null || sweep.startedAt <= attempt.endedAt)
  );
};

/** The Sweeps of `book` the Daemon attributes to `graph` by its own stamps. */
export const constellationSweeps = (
  graph: Constellation,
  book: VulnerabilityBook,
  handovers: ReadonlyArray<ConstellationHandover> = []
): ReadonlySet<SweepId> => {
  const leads = leadSessionsOf(graph, handovers);

  return new Set(
    [...book.sweeps.values()].flatMap((sweep) =>
      sweep.workspaceId === graph.workspaceId && stampedBy(graph, sweep, leads) ? [sweep.id] : []
    )
  );
};

/**
 * The open Lead seats `sessionId` holds now in `workspaceId`, from `model` alone: `E-LEAD-ONLY`
 * for a session that holds none. Never from a tool's input or a Turn's text.
 */
export const leadOf = (
  model: ReadModel,
  sessionId: SessionId,
  workspaceId: WorkspaceId,
  book: VulnerabilityBook
): Effect.Effect<ReadonlyArray<LeadSeat>, VulnerabilityRefused> => {
  const session = model.sessions.get(sessionId)?.session;

  const held = [...model.constellations.values()].filter(
    ({ graph }) => graph.leadSessionId === sessionId && !CLOSED.has(graph.state)
  );

  // V-399: a paused Constellation's seat is shut until Resume.
  const records = held.filter(({ graph }) => graph.state !== "paused");

  const here = records.filter(({ graph }) => graph.workspaceId === workspaceId);

  if (session !== undefined && records.length === 0 && held.length > 0)
    return Effect.fail(
      new VulnerabilityRefused({
        code: BOOK_REFUSALS.leadOnly,
        message:
          "The Constellation you lead is paused: its Lead dismisses nothing until it resumes",
        fix: `Leave it Open; dismiss once the user resumes the Constellation, or ${PROPOSE.charAt(0).toLowerCase()}${PROPOSE.slice(1)}`,
      })
    );

  if (session === undefined || records.length === 0)
    return Effect.fail(
      new VulnerabilityRefused({
        code: BOOK_REFUSALS.leadOnly,
        message: "Only the Lead of an open Constellation dismisses a Vulnerability on its own",
        fix: PROPOSE,
      })
    );

  if (here.length === 0)
    return Effect.fail(
      new VulnerabilityRefused({
        code: BOOK_REFUSALS.leadScope,
        message: "The Constellations you lead are in another Workspace",
        fix: "A Lead dismisses only what its own Constellation's Sweeps first found. Leave it Open.",
      })
    );

  return Effect.succeed(
    here.map(({ graph, handovers }) => ({
      lead: new LeadActor({
        constellationId: graph.id,
        sessionId,
        harness: session.harness,
        // As `agent` stamps a fix: an alias or default counts as unknown (ENG-1099).
        model: canonicalModel(session.model) === null ? null : session.model,
      }),
      sweeps: constellationSweeps(graph, book, handovers),
    }))
  );
};

/** A request that arrives already calling itself a Lead: the commit alone binds one. */
export const leadOutsideCommit = () =>
  new VulnerabilityRefused({
    code: BOOK_REFUSALS.leadOnly,
    message: "A Lead is bound inside the commit, never by the request",
    fix: "Send it as the calling agent session; the Daemon decides whether it holds a Lead seat.",
  });

/**
 * An agent's Lead command (`isLeadCommand`), as the commit decides it: the caller becomes the Lead seats the
 * session holds now, decided against the whole Workspace's book. Undefined for anything else.
 */
export const asLead = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  caller: VulnerabilityCaller,
  command: VulnerabilityCommand,
  book: VulnerabilityBook
) =>
  VulnerabilityCaller.$is("Agent")(caller) && isLeadCommand(command)
    ? Effect.map(leadOf(model, caller.sessionId, workspaceId, book), (seats) => ({
        caller: VulnerabilityCaller.Lead({ seats }),
        book,
      }))
    : Effect.succeed(undefined);

/**
 * The Workspace book as a Lead may see it (ADR 0146, V-371): without what any running Round has
 * not published, even when the Lead is also a running pair or has an unfollowable Subagent chain.
 */
export const leadProjection = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  model: ReadModel,
  workspaceId: WorkspaceId,
  sessionId: SessionId | null,
  all: VulnerabilityBook,
  staged: ReadonlyArray<EventEnvelope> = []
) {
  if (sessionId === null) return undefined;
  const visibility = runningRoundVisibility(model, workspaceId, all);

  if (visibility.sides.length === 0) return undefined;

  return yield* pairBook(store, visibility, all, all.sweeps, workspaceId, model.sequence, staged);
});

/**
 * What a command answers once committed. Only the Lead's own decision reaches past the caller's
 * checkout, and then only by the record it decided: never the rest of the Workspace.
 */
export const answerOf = (
  caller: VulnerabilityCaller,
  command: VulnerabilityCommand,
  all: VulnerabilityBook,
  scoped: VulnerabilityBook
): VulnerabilityBook => {
  if (!VulnerabilityCaller.$is("Agent")(caller) || !isLeadCommand(command)) return scoped;
  const id: VulnerabilityId = command.vulnerabilityId;
  const record = resolveVulnerability(all, id);

  const byThisLead =
    record?.dismissal?.lead?.lead.sessionId === caller.sessionId ||
    record?.lastLeadDismissal?.dismissal.lead.sessionId === caller.sessionId ||
    record?.labelAgreement?.lead.sessionId === caller.sessionId;

  if (record === undefined || !byThisLead) return scoped;
  const named = all.vulnerabilities.get(id);

  return {
    sweeps: scoped.sweeps,
    vulnerabilities: new Map([
      ...scoped.vulnerabilities,
      ...(named === undefined ? [] : [[id, named] as const]),
      [record.id, record],
    ]),
  };
};

/**
 * V-405 (ADR 0146): a confined session (a running pair, or a Subagent under one) gets this one
 * answer from `vulnerability_dismiss`, whatever the id, so nothing outside its pair view shows.
 */
export const confinedLeadDismiss = () =>
  new VulnerabilityRefused({
    code: BOOK_REFUSALS.confined,
    message:
      "This session is a pair of running paired Sweeps and does not dismiss until its Round settles",
    fix: "Call vulnerability_dismiss again once your paired Sweeps settle, or leave it Open.",
  });

/** The Constellation a decided Lead dismissal is stamped with, and the record it dismisses. */
export const leadDismissalOf = (events: ReadonlyArray<DomainEvent>) =>
  events.flatMap((event) =>
    DomainEvent.guards.VulnerabilityDismissed(event) && event.dismissal.lead != null
      ? [
          {
            constellationId: event.dismissal.lead.lead.constellationId,
            id: event.vulnerabilityId,
          },
        ]
      : []
  );

/** V-406: another open Constellation's Loop counts it, and that Loop's reports would omit it. */
export const countedByAnotherLoop = (id: VulnerabilityId) =>
  new VulnerabilityRefused({
    code: BOOK_REFUSALS.leadScope,
    message: `${id} is also counted by a Loop of another open Constellation`,
    fix: `Only the user dismisses a record another Constellation's Loop counts. Leave ${id} Open, fix it, or tell the user why it should be dismissed.`,
  });

/** The Lead agreements among `events`: the Constellation each is stamped with, and its record. */
const leadAgreementOf = (events: ReadonlyArray<DomainEvent>) =>
  events.flatMap((event) =>
    DomainEvent.guards.VulnerabilityUpdated(event) && event.labelAgreement !== undefined
      ? [
          {
            constellationId: event.labelAgreement.lead.constellationId,
            id: event.vulnerabilityId,
          },
        ]
      : []
  );

/**
 * ADR 0129: the refusal of a Lead that would agree with its own label, one recorded by a session
 * that is or was the Lead, or by its Fork or Subagent. Null when a second party recorded it.
 */
export const ownLabelRefusal = (
  model: ReadModel,
  book: VulnerabilityBook,
  events: ReadonlyArray<DomainEvent>
): VulnerabilityRefused | null => {
  for (const { constellationId, id } of leadAgreementOf(events)) {
    const seat = model.constellations.get(constellationId);
    const record = book.vulnerabilities.get(id);
    const leads = seat === undefined ? [] : [...leadSessionsOf(seat.graph, seat.handovers)];

    const recorders = [id, ...(record?.merged ?? [])].map((member) => {
      const v = book.vulnerabilities.get(member);
      const first = v === undefined ? undefined : firstSweepOf(v);

      return first === undefined ? null : (book.sweeps.get(first)?.sessionId ?? null);
    });

    const second =
      leads.length > 0 &&
      recorders.every(
        (by) => by !== null && !leads.some((lead) => samePrincipal(model.sessions, lead, by))
      );

    if (!second)
      return new VulnerabilityRefused({
        code: BOOK_REFUSALS.leadScope,
        message: `${id} was recorded by the Lead's own Subagent or Fork, so the Lead is no second party to its label`,
        fix: "It counts until another session finds it in the Round it was recorded in. Fix it, or tell the user why it should be dismissed.",
      });
  }

  return null;
};
