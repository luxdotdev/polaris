/**
 * The pure decider for Vulnerabilities and Sweeps (ADR 0123): a command, its caller and the
 * Workspace's book in, events or a refusal out. Every status rule is decided here.
 */
import {
  type Actor,
  Actor as Actors,
  BOOK_REFUSALS,
  checkFix,
  Dismissal,
  DismissalProposal,
  DomainEvent,
  LeadDismissal,
  reopensFixed,
  type SessionId,
  standingFixes,
  Sweep,
  SweepCredit,
  SweepId,
  Vulnerability,
  VulnerabilityFix,
  VulnerabilityId,
  VulnerabilityLink,
  VulnerabilityRefused,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { closedUnfinished, type PairedSweeps } from "../constellation/sweeps/index.ts";
import {
  byFingerprint,
  listed,
  originField,
  checkoutFields,
  resolveVulnerability,
  sameChainField,
  type SweepCheckout,
  type VulnerabilityBook,
} from "../store/vulnerabilities.ts";
import { type LeadSeat, VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import { linkedFindingEvents } from "./findingLinks.ts";
import { decideImport } from "./import/decide.ts";
import {
  FINISH_OVER_BUDGET_FIX,
  finishCapError,
  bookAfter,
  overBudget,
  scopeCapError,
  START_OVER_BUDGET_FIX,
} from "./listSize.ts";
import { evidenceBy, linksBy, overShare } from "./sessionShare.ts";
import type { PairBook } from "./pairBook.ts";
import { pairStartRefusal } from "./pairStart.ts";
import {
  anotherPairsAlone,
  runningReviews,
  samePair,
  seatFor,
  sharedAcrossSeats,
  storedGate,
} from "./storedGate.ts";

/** What a decision is made against: the book as the commit lock holds it, and when. */
export interface Deciding extends SweepCheckout {
  readonly book: VulnerabilityBook;
  readonly projection?: PairBook | undefined;
  readonly loopOrigin?: Sweep["loopOrigin"];
  readonly workspaceId: WorkspaceId;
  readonly numbers?: { readonly sweep: number; readonly vulnerability: number };
  readonly preExisting?: ((locations: Vulnerability["locations"]) => boolean) | undefined;
  readonly caller: VulnerabilityCaller;
  readonly at: string;
  /** The caller's place in paired Sweeps, from the graphs the same lock holds (ENG-1102). */
  readonly paired: PairedSweeps;
  /** Whether two sessions act for one another, so neither confirms the other's fix (`sameChain`). */
  readonly sameChain: (fixer: SessionId, sweeper: SessionId) => boolean;
}

type Decision = Effect.Effect<ReadonlyArray<DomainEvent>, VulnerabilityRefused>;

type Agent = Extract<VulnerabilityCaller, { readonly _tag: "Agent" }>;

type Of<T extends VulnerabilityCommand["_tag"]> = Extract<
  VulnerabilityCommand,
  { readonly _tag: T }
>;

const refuse = (code: string, message: string, fix: string) =>
  Effect.fail(new VulnerabilityRefused({ code, message, fix }));

const events = DomainEvent.cases;

// ── Who may ask ─────────────────────────────────────────────────────────────

/** Sweeps and records are an agent's; `doing` finishes "Only an agent session can …". */
const agentOnly = (caller: VulnerabilityCaller, doing: string) =>
  VulnerabilityCaller.$is("Agent")(caller)
    ? Effect.succeed(caller)
    : refuse(
        "E-AGENT-ONLY",
        `Only an agent session can ${doing}`,
        "Ask an agent to run a Sweep; a Client lists, reads, dismisses, reopens and merges."
      );

/** Only the user dismisses, reopens and merges by hand; an agent proposes. */
const userOnly = (caller: VulnerabilityCaller, doing: string, fix: string) =>
  VulnerabilityCaller.$is("User")(caller)
    ? Effect.succeed(caller.actor)
    : refuse("E-USER-ONLY", `Only the user can ${doing}`, fix);

// ── What the book holds ─────────────────────────────────────────────────────

/** The session's Sweep still running: its newest without an end. */
export const runningSweep = (book: VulnerabilityBook, sessionId: Agent["sessionId"]) =>
  [...book.sweeps.values()].findLast(
    (sweep) => sweep.sessionId === sessionId && sweep.endedAt === null
  );

/** The book the caller may see: its projection when a running Round hides anything, else `d.book`. */
const visibleBook = (d: Deciding) => d.projection?.book ?? d.book;

/** The session's running Sweep, unless it was started for a pair the session no longer works. */
const sweepOf = (d: Deciding, agent: Agent) => {
  const sweep = runningSweep(visibleBook(d), agent.sessionId);

  if (sweep === undefined)
    return refuse(
      "E-NO-SWEEP",
      "This agent session has no Sweep running",
      "Call sweep_start with the part of the workspace you are checking, then record."
    );

  const barred = pairStartRefusal(d.paired);

  if (barred !== null) return Effect.fail(barred);

  return samePair(sweep.pairing, d.paired.pairing)
    ? Effect.succeed(sweep)
    : refuse(
        "E-SWEEP-ABANDONED",
        sweep.pairing == null
          ? `Sweep ${sweep.id} was started before this session became a pair of ${d.paired.pairing?.taskId ?? "paired Sweeps"}`
          : `Sweep ${sweep.id} was started for ${sweep.pairing.worker}, which this session no longer works`,
        "Call sweep_start: it closes that Sweep and starts one for what you work on now."
      );
};

const unknown = (id: VulnerabilityId) =>
  refuse(
    "E-UNKNOWN",
    `${id} is not visible in this checkout`,
    "Call vulnerabilities to list the ones recorded here."
  );

/** A Lead decides across the Workspace's checkouts, so its unknown id points at all of them. */
const leadUnknown = (id: VulnerabilityId) =>
  refuse(
    "E-UNKNOWN",
    `${id} is not a Vulnerability of this Workspace that you can see`,
    'Call vulnerabilities { checkout: "all" } to list every checkout\'s records, then dismiss one by its id.'
  );

/**
 * The record `id` names, following a merge; a refusal when the Workspace has none. One only
 * the caller's sibling pairs found is not there for it either.
 */
const existing = (d: Deciding, id: VulnerabilityId) => {
  const found = resolveVulnerability(visibleBook(d), id);

  return found === undefined ? unknown(id) : Effect.succeed(found);
};

const statusName = (v: Vulnerability) => v.status[0]?.toUpperCase() + v.status.slice(1);

const mustBeOpen = (v: Vulnerability, doing: string) =>
  v.status === "open"
    ? Effect.void
    : refuse(
        "E-NOT-OPEN",
        `${v.id} is ${statusName(v)}; ${doing} needs an Open Vulnerability`,
        v.status === "fixed"
          ? "A Fixed Vulnerability reopens when a later Sweep finds it again: record it in a Sweep."
          : "A Dismissed Vulnerability stays Dismissed until the user reopens it."
      );

// ── Sweeps ──────────────────────────────────────────────────────────────────

/**
 * The running Sweeps a new one replaces: the session's own, started for another pair or none,
 * and any other session's for the pair's worker Task this session works now.
 */
const abandoned = (d: Deciding, agent: Agent) =>
  [...visibleBook(d).sweeps.values()].filter(
    (sweep) =>
      sweep.endedAt === null &&
      (sweep.sessionId === agent.sessionId ||
        (d.paired.pairing !== null &&
          sweep.pairing != null &&
          samePair(sweep.pairing, d.paired.pairing)))
  );

const startSweep = (d: Deciding, { scope }: Of<"StartSweep">): Decision =>
  Effect.gen(function* () {
    const agent = yield* agentOnly(d.caller, "run a Sweep");

    const barred = pairStartRefusal(d.paired);

    if (barred !== null) return yield* barred;
    const running = runningSweep(visibleBook(d), agent.sessionId);

    if (running !== undefined && samePair(running.pairing, d.paired.pairing))
      return yield* refuse(
        "E-SWEEP-RUNNING",
        `Sweep ${running.id} (${running.scope}) is still running in this agent session`,
        "Call sweep_finish with its coverage, then start the next Sweep."
      );

    const capped = scopeCapError(scope);

    if (capped !== null) return yield* Effect.fail(capped);

    const sweep = new Sweep({
      id: SweepId.make(`S-${d.numbers?.sweep ?? d.book.sweeps.size + 1}`),
      workspaceId: d.workspaceId,
      ...checkoutFields(d),
      sessionId: agent.sessionId,
      harness: agent.harness,
      model: agent.model,
      source: null,
      scope,
      coverage: null,
      found: [],
      noLongerFound: [],
      fixed: [],
      startedAt: d.at,
      endedAt: null,
      pairing: d.paired.pairing,
      loopOrigin: d.loopOrigin ?? null,
    });

    return [...abandoned(d, agent).map(closedUnfinished), events.SweepStarted.make({ sweep })];
  });

/** The Open records `ids` name, once each; one this Sweep found itself contradicts it. */
const noLongerFound = (d: Deciding, sweep: Sweep, ids: ReadonlyArray<VulnerabilityId>) =>
  Effect.gen(function* () {
    const targets = new Map<VulnerabilityId, Vulnerability>();

    for (const id of ids) {
      const target = yield* existing(d, id);

      if (sweep.found.includes(target.id))
        return yield* refuse(
          "E-CONTRADICTION",
          `Sweep ${sweep.id} recorded ${target.id} as found, so it can't also no longer find it`,
          `Leave ${target.id} out of noLongerFinds.`
        );

      if (target.status !== "dismissed") targets.set(target.id, target);
    }

    return [...targets.values()];
  });

const confirms = (v: Vulnerability | undefined, sweep: Sweep) =>
  v?.status === "open" && checkFix(v, sweep) === "verified";

/** Whether a standing fix of `v` came from the Sweep session's own chain (ENG-1639). */
const fixedInChain = (d: Deciding, v: Vulnerability, sweeper: SessionId) =>
  standingFixes(v).some((fix) => d.sameChain(fix.sessionId, sweeper));

const confirmsStored = (d: Deciding, id: VulnerabilityId, sweep: Sweep, sweeper: SessionId) => {
  const record = resolveVulnerability(d.book, id);
  const storedSweep = d.book.sweeps.get(sweep.id) ?? sweep;

  return (
    record !== undefined &&
    !storedSweep.found.includes(record.id) &&
    confirms(record, storedSweep) &&
    !fixedInChain(d, record, sweeper)
  );
};

const isBareFinish = (command: Of<"FinishSweep">) =>
  command.coverage.clean.length === 0 &&
  command.coverage.notChecked.length === 0 &&
  command.noLongerFinds.length === 0;

const finishSweep = (d: Deciding, command: Of<"FinishSweep">): Decision =>
  Effect.gen(function* () {
    const agent = yield* agentOnly(d.caller, "finish a Sweep");
    const sweep = yield* sweepOf(d, agent);
    const capped = finishCapError(command.coverage, command.noLongerFinds);

    if (capped !== null) return yield* Effect.fail(capped);
    const missing = yield* noLongerFound(d, sweep, command.noLongerFinds);

    // V-414: each record no longer found is the one the caller named, never a hidden survivor.
    yield* storedGate(
      d,
      missing.map((seen) => ({ seen, requireSameId: true }))
    );
    const on = { workspaceId: d.workspaceId, sweepId: sweep.id };
    const independent = missing.filter((v) => confirms(v, sweep));
    const sameChain = independent.filter((v) => fixedInChain(d, v, agent.sessionId));

    const viewConfirmations = independent.filter((v) => !sameChain.includes(v)).map((v) => v.id);

    const observation = {
      ...on,
      coverage: command.coverage,
      noLongerFound: missing.map((v) => v.id),
      ...sameChainField(sameChain.length === 0 ? undefined : sameChain.map((v) => v.id)),
    };

    return [
      events.SweepFinished.make(
        d.projection === undefined || viewConfirmations.length === 0
          ? observation
          : { ...observation, viewConfirmations }
      ),
      ...viewConfirmations
        .filter((id) => confirmsStored(d, id, sweep, agent.sessionId))
        .map((vulnerabilityId) => events.VulnerabilityFixed.make({ ...on, vulnerabilityId })),
    ];
  });

// ── Records ─────────────────────────────────────────────────────────────────

const matchDraft = (d: Deciding, fingerprints: ReadonlyArray<string>) => {
  const projection = d.projection;

  if (projection === undefined) return byFingerprint(d.book, fingerprints);

  return (
    byFingerprint(projection.book, fingerprints) ??
    listed(d.book).find(
      (v) => projection.firstFingerprints.get(v.id)?.some((f) => fingerprints.includes(f)) === true
    )
  );
};

const record = (d: Deciding, { draft, fingerprints, known }: Of<"Record">): Decision =>
  Effect.gen(function* () {
    const agent = yield* agentOnly(d.caller, "record a Vulnerability");
    const sweep = yield* sweepOf(d, agent);

    const target = known === null ? matchDraft(d, fingerprints) : yield* existing(d, known);
    const observationVerified = d.preExisting?.(draft.locations) === true;

    if (target !== undefined) {
      // V-414: a re-find lands on the record the caller names, never on a hidden merge's survivor.
      const [stored] = yield* storedGate(d, [{ seen: target, requireSameId: true }]);

      return [
        events.VulnerabilityFound.make({
          workspaceId: d.workspaceId,
          vulnerabilityId: target.id,
          sweepId: sweep.id,
          // The log reopens the authoritative record; the caller's replay has its own standing.
          reopens: reopensFixed(stored!, sweep.id),
          clearsPreExisting: !observationVerified,
          observationVerified,
          severity: draft.severity,
          locations: draft.locations,
          evidence: evidenceBy(draft.evidence, agent.sessionId),
          fingerprints,
        }),
      ];
    }

    const vulnerability = new Vulnerability({
      id: VulnerabilityId.make(`V-${d.numbers?.vulnerability ?? d.book.vulnerabilities.size + 1}`),
      workspaceId: d.workspaceId,
      title: draft.title,
      ...originField(observationVerified || undefined),
      severity: draft.severity,
      locations: draft.locations,
      description: draft.description,
      attackScenario: draft.attackScenario,
      suggestedFix: draft.suggestedFix,
      evidence: evidenceBy(draft.evidence, agent.sessionId),
      cwe: draft.cwe,
      status: "open",
      dismissal: null,
      proposedDismissal: null,
      fingerprints,
      credits: [new SweepCredit({ sweepId: sweep.id, severity: draft.severity, at: d.at })],
      firstSweep: sweep.id,
      fixes: [],
      fixedBy: null,
      links: [VulnerabilityLink.cases.Session.make({ sessionId: agent.sessionId })],
      mergedInto: null,
      merged: [],
      recordedAt: d.at,
      updatedAt: d.at,
    });

    return [events.VulnerabilityRecorded.make({ vulnerability, observationVerified })];
  });

/** What an agent may not do to a record a running review Task's pairs are still finding. */
const stillSweeping = (d: Deciding, v: Vulnerability, rule: string, book: VulnerabilityBook) => {
  const reviews = runningReviews(d, v, book).join(", ");

  return refuse(
    "E-SWEEP-INDEPENDENT",
    `${v.id} was found by ${reviews}'s paired Sweeps, which are still running; ${rule} until ${reviews} settles`,
    `Leave ${v.id} as it is and say what you would change; the user, or anyone once ${reviews} settles, can do it.`
  );
};

const addsSomething = (c: Of<"Update">) =>
  c.evidence !== null || c.suggestedFix !== null || c.fix !== null || c.links.length > 0;

const update = (d: Deciding, command: Of<"Update">): Decision =>
  Effect.gen(function* () {
    const agent = yield* agentOnly(d.caller, "update a Vulnerability");
    const visible = visibleBook(d);
    const target = yield* existing(d, command.vulnerabilityId);
    const on = { workspaceId: d.workspaceId, vulnerabilityId: target.id };
    const decided: Array<DomainEvent> = [];

    if (anotherPairsAlone(d, target, visible))
      return yield* stillSweeping(
        d,
        target,
        `only the pair that found ${target.id} adds to it`,
        visible
      );

    if (command.fix !== null) yield* mustBeOpen(target, "recording a fix");

    if (command.proposeDismissal !== null) yield* mustBeOpen(target, "proposing a dismissal");

    yield* storedGate(d, [
      { seen: target, requireSameId: true, requireNotAnotherPairsAlone: true },
    ]);

    // Replay checks Open standing independently in the stored book and in each pair's view.
    if (addsSomething(command))
      decided.push(
        events.VulnerabilityUpdated.make({
          ...on,
          sessionId: agent.sessionId,
          pairing: d.paired.pairing,
          evidence: evidenceBy(command.evidence, agent.sessionId),
          suggestedFix: command.suggestedFix,
          links: linksBy(command.links, agent.sessionId),
          // A fix never changes the status: only a later, independent Sweep makes it Fixed.
          fix:
            command.fix === null
              ? null
              : new VulnerabilityFix({
                  sessionId: agent.sessionId,
                  harness: agent.harness,
                  model: agent.model,
                  commit: command.fix.commit,
                  note: command.fix.note,
                  afterSweep: d.numbers === undefined ? d.book.sweeps.size : d.numbers.sweep - 1,
                  pairing: d.paired.pairing,
                  at: d.at,
                }),
        })
      );

    if (command.proposeDismissal !== null)
      decided.push(
        events.VulnerabilityDismissalProposed.make({
          ...on,
          pairing: d.paired.pairing,
          proposal: new DismissalProposal({
            reason: command.proposeDismissal.reason,
            note: command.proposeDismissal.note,
            sessionId: agent.sessionId,
            at: d.at,
          }),
        })
      );

    return decided.length > 0
      ? decided
      : yield* refuse(
          "E-EMPTY",
          `Nothing to change on ${target.id}`,
          "Pass evidence, suggestedFix, fix, links or proposeDismissal."
        );
  });

// ── The user's changes ──────────────────────────────────────────────────────

const PROPOSE =
  "Propose it with vulnerability_record { id, proposeDismissal: { reason, note } }; the user decides.";

const dismissed = (d: Deciding, target: Vulnerability, dismissal: Dismissal) => [
  events.VulnerabilityDismissed.make({
    workspaceId: d.workspaceId,
    vulnerabilityId: target.id,
    dismissal,
  }),
];

const LEAVE_OPEN = "Leave it Open, fix it, or tell the user why it should be dismissed.";

/**
 * A Lead's own dismissal (ADR 0146): only a record its Constellation's Sweeps first found, Open,
 * and never one the user reopened. Its seats were bound in the commit, never taken from input.
 */
const leadDismiss = (d: Deciding, seats: ReadonlyArray<LeadSeat>, command: Of<"Dismiss">) =>
  Effect.gen(function* () {
    // Decided on what the Lead may see: a running Round's finds, proposals and merges are not there.
    const visible = visibleBook(d);
    const seen = resolveVulnerability(visible, command.vulnerabilityId);

    if (seen === undefined || anotherPairsAlone(d, seen, visible))
      return yield* leadUnknown(command.vulnerabilityId);
    const seat = seatFor(seats, seen, visible);

    if (seat === undefined)
      return yield* sharedAcrossSeats(seats, seen, visible)
        ? refuse(
            BOOK_REFUSALS.leadScope,
            `${seen.id} is credited to more than one open Constellation you lead; a dismissal can only be stamped with one`,
            `Only the user can dismiss a record shared across multiple open Constellations you lead. ${LEAVE_OPEN}`
          )
        : refuse(
            BOOK_REFUSALS.leadScope,
            `${seen.id} was not first found by a Sweep of the Constellation you lead`,
            `A Lead dismisses only records its own Constellation's Sweeps first found; ${seen.id} is the user's. ${LEAVE_OPEN}`
          );

    if (seen.reopenedByUser === true)
      return yield* refuse(
        BOOK_REFUSALS.userReopened,
        `The user reopened ${seen.id}; only the user dismisses it now`,
        LEAVE_OPEN
      );

    yield* mustBeOpen(seen, "dismissing");

    if (runningReviews(d, seen, visible).length > 0)
      return yield* stillSweeping(d, seen, "a Lead does not dismiss it", visible);
    const note = command.note?.trim() ?? "";

    if (note === "")
      return yield* refuse(
        "E-NOTE-REQUIRED",
        `A Lead's dismissal of ${seen.id} needs a note`,
        "Say what you checked in the record and the code, then call it again."
      );

    // Consult stored rows only through the shared gate, naming nothing hidden on conflict.
    yield* storedGate(d, [
      {
        seen,
        requireSameId: true,
        requireSameStatus: true,
        requireNoHiddenMerge: true,
        requireNoRunningReviews: true,
        requireNotUserReopened: true,
        requireSeat: seat,
      },
    ]);

    // Every book holding it is measured in the commit (`checkHoldingBookBudgets`), the Lead's own too.
    return dismissed(
      d,
      seen,
      new Dismissal({
        reason: command.reason,
        note,
        // A stand-in for older Clients: `lead` says who dismissed it (`dismissedBy`).
        by: Actors.cases.Client.make({}),
        at: d.at,
        imported: null,
        lead: new LeadDismissal({
          lead: seat.lead,
          proposedBy: seen.proposedDismissal?.sessionId ?? null,
        }),
      })
    );
  });

const dismiss = (d: Deciding, command: Of<"Dismiss">): Decision =>
  Effect.gen(function* () {
    if (VulnerabilityCaller.$is("Lead")(d.caller))
      return yield* leadDismiss(d, d.caller.seats, command);

    const actor: Actor = yield* userOnly(d.caller, "dismiss a Vulnerability", PROPOSE);
    const target = yield* existing(d, command.vulnerabilityId);
    yield* mustBeOpen(target, "dismissing");

    return dismissed(
      d,
      target,
      new Dismissal({
        reason: command.reason,
        note: command.note,
        by: actor,
        at: d.at,
        imported: null,
      })
    );
  });

const reopen = (d: Deciding, command: Of<"Reopen">): Decision =>
  Effect.gen(function* () {
    const actor = yield* userOnly(
      d.caller,
      "reopen a Vulnerability",
      "Record it in a Sweep if you find it again; a Dismissed one stays Dismissed until the user reopens it."
    );

    const target = yield* existing(d, command.vulnerabilityId);

    if (target.status === "dismissed")
      return [
        events.VulnerabilityReopened.make({
          workspaceId: d.workspaceId,
          vulnerabilityId: target.id,
          actor,
        }),
      ];

    return yield* target.status === "fixed"
      ? refuse(
          "E-FIXED",
          `${target.id} is Fixed; it reopens only when a later Sweep finds it again`,
          "Ask an agent to sweep the code it is in."
        )
      : refuse("E-ALREADY-OPEN", `${target.id} is already Open`, "Nothing to do.");
  });

/**
 * Whether the merge reopens `into`, or its refusal. A merge changes a status only as a
 * reopening would: the user's for a Dismissed one, a later Sweep's find for a Fixed one.
 */
const mergeReopens = (d: Deciding, from: Vulnerability, into: Vulnerability) => {
  const pair = [from, into];
  const dismissed = pair.find((v) => v.status === "dismissed");
  const leadDismissed = pair.find((v) => v.status === "dismissed" && v.dismissal?.lead != null);
  const fixed = pair.find((v) => v.status === "fixed");
  const open = pair.find((v) => v.status === "open");

  if (leadDismissed !== undefined && !VulnerabilityCaller.$is("User")(d.caller))
    return refuse(
      "E-USER-ONLY",
      `${leadDismissed.id} was dismissed by a Lead; only the user can merge it`,
      `Leave them apart and say they are one flaw; the user reopens ${leadDismissed.id} or merges them.`
    );

  if (from.status === into.status) return Effect.succeed(false);

  if (dismissed !== undefined && !VulnerabilityCaller.$is("User")(d.caller))
    return refuse(
      "E-USER-ONLY",
      `${dismissed.id} is Dismissed; only the user can merge it with a Vulnerability that isn't`,
      `Leave them apart and say they are one flaw; the user reopens ${dismissed.id} or merges them.`
    );

  if (dismissed !== undefined && fixed !== undefined)
    return refuse(
      "E-NOT-OPEN",
      `${dismissed.id} is Dismissed and ${fixed.id} is Fixed; merged, one of them would change status`,
      `Reopen ${dismissed.id} first.`
    );

  // Open with Fixed: only when a Sweep started after the fix was confirmed found the Open one.
  if (
    fixed !== undefined &&
    open !== undefined &&
    !open.credits.some((credit) => reopensFixed(fixed, credit.sweepId))
  )
    return refuse(
      "E-FIXED",
      `${fixed.id} is Fixed, and no Sweep started after ${fixed.fixedBy ?? "its fix"} found ${open.id}; merging would reopen it`,
      `If the flaw is still there, record it in a new Sweep with known: "${fixed.id}"; then merge.`
    );

  return Effect.succeed(into.status !== "open");
};

const admitsMerge = (
  d: Deciding,
  from: Vulnerability,
  into: Vulnerability,
  agent: boolean,
  visible: VulnerabilityBook
) =>
  Effect.gen(function* () {
    // Merged by an agent, two pairs' different finds would read as one both found.
    const sweeping = agent
      ? [from, into].find((v) => runningReviews(d, v, visible).length > 0)
      : undefined;

    if (sweeping !== undefined)
      return yield* stillSweeping(
        d,
        sweeping,
        "only the user merges what its pairs found",
        visible
      );

    if (from.mergedInto !== null)
      return yield* refuse(
        "E-MERGED",
        `${from.id} was already merged into ${from.mergedInto}`,
        `Use ${from.mergedInto}.`
      );

    if (from.id === into.id)
      return yield* refuse(
        "E-SAME",
        `${from.id} can't be merged into itself`,
        "Name two different Vulnerabilities."
      );

    return yield* mergeReopens(d, from, into);
  });

/**
 * A running pair's one answer to any merge (V-407, V-411, V-414): decided before a book is read,
 * so it says nothing of what a sibling pair or another review did.
 */
export const pairMergeRefused = () =>
  refuse(
    "E-SWEEP-INDEPENDENT",
    "A paired Sweep's worker, or a Subagent under one, doesn't merge Vulnerabilities while its review runs: each pair records what it finds on its own",
    'Keep both records and say in your Claim which repeats which ("<id> repeats <id>"). Once the review settles, anyone can merge them with { id, duplicateOf }.'
  );

const merge = (d: Deciding, command: Of<"Merge">): Decision =>
  Effect.gen(function* () {
    const sessionId = VulnerabilityCaller.$is("Agent")(d.caller) ? d.caller.sessionId : null;

    // A Subagent under a pair, followable or not, holds the pair's running sides.
    if (sessionId !== null && (d.paired.pairing !== null || d.paired.visibility.sides.length > 0))
      return yield* pairMergeRefused();
    const visible = visibleBook(d);
    const from = visible.vulnerabilities.get(command.from);
    const into = yield* existing(d, command.into);

    if (from === undefined) return yield* unknown(command.from);

    const reopens = yield* admitsMerge(d, from, into, sessionId !== null, visible);

    if (sessionId !== null && d.projection !== undefined)
      yield* storedGate(
        d,
        [from, into].map((seen) => ({
          seen,
          requireSameId: true,
          requireSameStatus: true,
          requireNoHiddenMerge: true,
          requireNoRunningReviews: true,
        }))
      );

    return [
      events.VulnerabilitiesMerged.make({
        workspaceId: d.workspaceId,
        from: from.id,
        into: into.id,
        reopens,
        sessionId,
        pairing: d.paired.pairing,
      }),
    ];
  });

// ── Risk Findings ───────────────────────────────────────────────────────────

/**
 * Never an agent: a linked Finding takes the Vulnerability's Severity, and an agent could
 * lower a Finding on its own change by recording a Low one and linking it.
 */
const linkFinding = (d: Deciding, command: Of<"LinkFinding">): Decision =>
  Effect.gen(function* () {
    if (VulnerabilityCaller.$is("Agent")(d.caller))
      return yield* refuse(
        "E-REVIEWER-ONLY",
        "Only the Reviewer or the user links a Risk Finding to a Vulnerability",
        "Name the Vulnerability in your reply; the review of the fixing change links it."
      );

    const target = yield* existing(d, command.vulnerabilityId);

    if (target.status === "dismissed")
      return yield* refuse(
        "E-NOT-OPEN",
        `${target.id} is Dismissed; a Risk Finding links to an Open or Fixed Vulnerability`,
        "Reopen it first, if the flaw is real."
      );

    return [
      events.VulnerabilityUpdated.make({
        workspaceId: d.workspaceId,
        vulnerabilityId: target.id,
        sessionId: null,
        evidence: null,
        suggestedFix: null,
        fix: null,
        links: [
          VulnerabilityLink.cases.RiskFinding.make({
            summaryId: command.summaryId,
            findingId: command.findingId,
          }),
        ],
      }),
      events.RiskFindingLinked.make({
        summaryId: command.summaryId,
        findingId: command.findingId,
        vulnerabilityId: target.id,
        severity: target.severity,
      }),
    ];
  });

/** `decision`, refused when the list after it would pass what a feed's snapshot carries. */
const bounded = (d: Deciding, decision: Decision, fix?: string): Decision =>
  Effect.flatMap(decision, (decided) => {
    const refused =
      overShare(d.book, bookAfter(d.book, decided, d.at), d.caller, "E-TOO-LARGE") ??
      overBudget(d.book, decided, d.at, "E-TOO-LARGE", d.projection?.book, fix);

    return refused === null ? Effect.succeed(decided) : Effect.fail(refused);
  });

const decideAny = (d: Deciding, command: VulnerabilityCommand): Decision =>
  VulnerabilityCommand.$match(command, {
    StartSweep: (c) => bounded(d, startSweep(d, c), START_OVER_BUDGET_FIX),
    Record: (c) => bounded(d, record(d, c)),
    Update: (c) => bounded(d, update(d, c)),
    // A bare finish (no coverage text or noLongerFinds) closes a running Sweep even in a full book.
    FinishSweep: (c) =>
      isBareFinish(c) ? finishSweep(d, c) : bounded(d, finishSweep(d, c), FINISH_OVER_BUDGET_FIX),
    Dismiss: (c) => dismiss(d, c),
    Reopen: (c) => reopen(d, c),
    Merge: (c) =>
      VulnerabilityCaller.$is("Daemon")(d.caller)
        ? refuse(
            "E-USER-ONLY",
            "Only the user or an agent merges Vulnerabilities",
            "Nothing to do."
          )
        : merge(d, c),
    LinkFinding: (c) => linkFinding(d, c),
    Import: (c) => decideImport(d, c.report),
  });

/** Decide one command. Pure: the same book, caller and command give the same events. */
export const decide = (d: Deciding, command: VulnerabilityCommand): Decision =>
  VulnerabilityCaller.$is("Lead")(d.caller) && !VulnerabilityCommand.$is("Dismiss")(command)
    ? refuse(
        BOOK_REFUSALS.leadOnly,
        "A Lead's own authority covers dismissing only",
        "Use your agent tools for anything else."
      )
    : Effect.map(decideAny(d, command), (decided) => [
        ...decided,
        ...linkedFindingEvents(d.book, decided, d.at),
      ]);
