/**
 * The pure decider for Vulnerabilities and Sweeps (ADR 0123): a command, its caller and the
 * Workspace's book in, events or a refusal out. Every status rule is decided here.
 */
import {
  type Actor,
  checkFix,
  Dismissal,
  DismissalProposal,
  DomainEvent,
  reopensFixed,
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
import {
  byFingerprint,
  resolveVulnerability,
  type VulnerabilityBook,
} from "../store/vulnerabilities.ts";
import { VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import { decideImport } from "./import/decide.ts";
import { overBudget } from "./listSize.ts";

/** What a decision is made against: the book as the commit lock holds it, and when. */
export interface Deciding {
  readonly book: VulnerabilityBook;
  readonly workspaceId: WorkspaceId;
  readonly caller: VulnerabilityCaller;
  readonly at: string;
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

const sweepOf = (d: Deciding, agent: Agent) => {
  const sweep = runningSweep(d.book, agent.sessionId);

  return sweep === undefined
    ? refuse(
        "E-NO-SWEEP",
        "This agent session has no Sweep running",
        "Call sweep_start with the part of the workspace you are checking, then record."
      )
    : Effect.succeed(sweep);
};

const unknown = (id: VulnerabilityId) =>
  refuse(
    "E-UNKNOWN",
    `${id} is not a Vulnerability of this workspace`,
    "Call vulnerabilities to list the ones recorded here."
  );

/** The record `id` names, following a merge; a refusal when the Workspace has none. */
const existing = (book: VulnerabilityBook, id: VulnerabilityId) => {
  const found = resolveVulnerability(book, id);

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

const startSweep = (d: Deciding, { scope }: Of<"StartSweep">): Decision =>
  Effect.gen(function* () {
    const agent = yield* agentOnly(d.caller, "run a Sweep");
    const running = runningSweep(d.book, agent.sessionId);

    if (running !== undefined)
      return yield* refuse(
        "E-SWEEP-RUNNING",
        `Sweep ${running.id} (${running.scope}) is still running in this agent session`,
        "Call sweep_finish with its coverage, then start the next Sweep."
      );

    const sweep = new Sweep({
      id: SweepId.make(`S-${d.book.sweeps.size + 1}`),
      workspaceId: d.workspaceId,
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
    });

    return [events.SweepStarted.make({ sweep })];
  });

/** The Open records `ids` name, once each; one this Sweep found itself contradicts it. */
const noLongerFound = (d: Deciding, sweep: Sweep, ids: ReadonlyArray<VulnerabilityId>) =>
  Effect.gen(function* () {
    const targets = new Map<VulnerabilityId, Vulnerability>();

    for (const id of ids) {
      const target = yield* existing(d.book, id);

      if (sweep.found.includes(target.id))
        return yield* refuse(
          "E-CONTRADICTION",
          `Sweep ${sweep.id} recorded ${target.id} as found, so it can't also no longer find it`,
          `Leave ${target.id} out of noLongerFinds.`
        );

      if (target.status === "open") targets.set(target.id, target);
    }

    return [...targets.values()];
  });

const finishSweep = (d: Deciding, command: Of<"FinishSweep">): Decision =>
  Effect.gen(function* () {
    const agent = yield* agentOnly(d.caller, "finish a Sweep");
    const sweep = yield* sweepOf(d, agent);
    const missing = yield* noLongerFound(d, sweep, command.noLongerFinds);
    const on = { workspaceId: d.workspaceId, sweepId: sweep.id };

    return [
      events.SweepFinished.make({
        ...on,
        coverage: command.coverage,
        noLongerFound: missing.map((v) => v.id),
      }),
      // Fixed only here: a later Sweep, independent of every standing fix (`checkFix`).
      ...missing
        .filter((v) => checkFix(v, sweep) === "verified")
        .map((v) => events.VulnerabilityFixed.make({ ...on, vulnerabilityId: v.id })),
    ];
  });

// ── Records ─────────────────────────────────────────────────────────────────

const record = (d: Deciding, { draft, fingerprints, known }: Of<"Record">): Decision =>
  Effect.gen(function* () {
    const agent = yield* agentOnly(d.caller, "record a Vulnerability");
    const sweep = yield* sweepOf(d, agent);

    const target =
      known === null ? byFingerprint(d.book, fingerprints) : yield* existing(d.book, known);

    if (target !== undefined)
      return [
        events.VulnerabilityFound.make({
          workspaceId: d.workspaceId,
          vulnerabilityId: target.id,
          sweepId: sweep.id,
          // Fixed reopens only here, and only for a Sweep started after the one that fixed it.
          reopens: reopensFixed(target, sweep.id),
          severity: draft.severity,
          locations: draft.locations,
          evidence: draft.evidence,
          fingerprints,
        }),
      ];

    const vulnerability = new Vulnerability({
      id: VulnerabilityId.make(`V-${d.book.vulnerabilities.size + 1}`),
      workspaceId: d.workspaceId,
      title: draft.title,
      severity: draft.severity,
      locations: draft.locations,
      description: draft.description,
      attackScenario: draft.attackScenario,
      suggestedFix: draft.suggestedFix,
      evidence: draft.evidence,
      cwe: draft.cwe,
      status: "open",
      dismissal: null,
      proposedDismissal: null,
      fingerprints,
      credits: [new SweepCredit({ sweepId: sweep.id, severity: draft.severity, at: d.at })],
      fixes: [],
      fixedBy: null,
      links: [VulnerabilityLink.cases.Session.make({ sessionId: agent.sessionId })],
      mergedInto: null,
      merged: [],
      recordedAt: d.at,
      updatedAt: d.at,
    });

    return [events.VulnerabilityRecorded.make({ vulnerability })];
  });

const addsSomething = (c: Of<"Update">) =>
  c.evidence !== null || c.suggestedFix !== null || c.fix !== null || c.links.length > 0;

const update = (d: Deciding, command: Of<"Update">): Decision =>
  Effect.gen(function* () {
    const agent = yield* agentOnly(d.caller, "update a Vulnerability");
    const target = yield* existing(d.book, command.vulnerabilityId);
    const on = { workspaceId: d.workspaceId, vulnerabilityId: target.id };
    const decided: Array<DomainEvent> = [];

    if (command.fix !== null) yield* mustBeOpen(target, "recording a fix");

    if (addsSomething(command))
      decided.push(
        events.VulnerabilityUpdated.make({
          ...on,
          sessionId: agent.sessionId,
          evidence: command.evidence,
          suggestedFix: command.suggestedFix,
          links: command.links,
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
                  afterSweep: d.book.sweeps.size,
                  at: d.at,
                }),
        })
      );

    if (command.proposeDismissal !== null) {
      yield* mustBeOpen(target, "proposing a dismissal");
      decided.push(
        events.VulnerabilityDismissalProposed.make({
          ...on,
          proposal: new DismissalProposal({
            reason: command.proposeDismissal.reason,
            note: command.proposeDismissal.note,
            sessionId: agent.sessionId,
            at: d.at,
          }),
        })
      );
    }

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
  "Propose it with vulnerability_update { proposeDismissal: { reason, note } }; the user decides.";

const dismiss = (d: Deciding, command: Of<"Dismiss">): Decision =>
  Effect.gen(function* () {
    const actor: Actor = yield* userOnly(d.caller, "dismiss a Vulnerability", PROPOSE);
    const target = yield* existing(d.book, command.vulnerabilityId);
    yield* mustBeOpen(target, "dismissing");

    return [
      events.VulnerabilityDismissed.make({
        workspaceId: d.workspaceId,
        vulnerabilityId: target.id,
        dismissal: new Dismissal({
          reason: command.reason,
          note: command.note,
          by: actor,
          at: d.at,
          imported: null,
        }),
      }),
    ];
  });

const reopen = (d: Deciding, command: Of<"Reopen">): Decision =>
  Effect.gen(function* () {
    const actor = yield* userOnly(
      d.caller,
      "reopen a Vulnerability",
      "Record it in a Sweep if you find it again; a Dismissed one stays Dismissed until the user reopens it."
    );

    const target = yield* existing(d.book, command.vulnerabilityId);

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
  const fixed = pair.find((v) => v.status === "fixed");
  const open = pair.find((v) => v.status === "open");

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

const merge = (d: Deciding, command: Of<"Merge">): Decision =>
  Effect.gen(function* () {
    const sessionId = VulnerabilityCaller.$is("Agent")(d.caller) ? d.caller.sessionId : null;
    const from = d.book.vulnerabilities.get(command.from);
    const into = yield* existing(d.book, command.into);

    if (from === undefined) return yield* unknown(command.from);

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

    return [
      events.VulnerabilitiesMerged.make({
        workspaceId: d.workspaceId,
        from: from.id,
        into: into.id,
        reopens: yield* mergeReopens(d, from, into),
        sessionId,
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

    const target = yield* existing(d.book, command.vulnerabilityId);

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
const bounded = (d: Deciding, decision: Decision): Decision =>
  Effect.flatMap(decision, (decided) => {
    const refused = overBudget(d.book, decided, d.at, "E-TOO-LARGE");

    return refused === null ? Effect.succeed(decided) : Effect.fail(refused);
  });

/** Decide one command. Pure: the same book, caller and command give the same events. */
export const decide = (d: Deciding, command: VulnerabilityCommand): Decision =>
  VulnerabilityCommand.$match(command, {
    StartSweep: (c) => startSweep(d, c),
    Record: (c) => bounded(d, record(d, c)),
    Update: (c) => bounded(d, update(d, c)),
    FinishSweep: (c) => finishSweep(d, c),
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
