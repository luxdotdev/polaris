/** A book driven through the real decider and fold, for the Vulnerabilities tests. */
import {
  Actor,
  type DomainEvent,
  type Severity,
  SessionId,
  SweepCoverage,
  type VulnerabilityDraft,
  VulnerabilityEvidence,
  VulnerabilityId,
  VulnerabilityLocation,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Result } from "effect";
import { type ConstellationRecords, pairedSweeps } from "../constellation/sweeps/index.ts";
import {
  emptyBook,
  foldVulnerabilityEvent,
  isVulnerabilityEvent,
  resolveVulnerability,
  type VulnerabilityBook,
  type VulnerabilityEvent,
} from "../store/vulnerabilities.ts";
import { VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import { decide } from "./decider.ts";
import { fingerprintsOf } from "./fingerprint.ts";
import { projectPairBook } from "./pairBook.ts";

export const WORKSPACE = WorkspaceId.make("workspace-1");

export const USER = VulnerabilityCaller.User({ actor: Actor.cases.Client.make({}) });

export const DAEMON = VulnerabilityCaller.Daemon();

export const agent = (name: string, harness: string, model: string | null) =>
  VulnerabilityCaller.Agent({ sessionId: SessionId.make(name), harness, model });

export const OPUS = agent("opus-session", "claude", "claude-opus-5-5");

export const OPUS_AGAIN = agent("second-opus-session", "claude", "claude-opus-5-5");

export const SONNET = agent("sonnet-session", "claude", "claude-sonnet-5-5");

export const CODEX = agent("codex-session", "codex", "gpt-6.1-sol");

export const v = (number: number) => VulnerabilityId.make(`V-${number}`);

export const draft = (
  title: string,
  severity: Severity = "high",
  path = "src/api/search.ts"
): VulnerabilityDraft => ({
  title,
  severity,
  locations: [VulnerabilityLocation.cases.Code.make({ path, lines: { start: 10, end: 14 } })],
  description: "The query is built by concatenating the search term.",
  attackScenario: "Anyone signed in reads other tenants' rows.",
  suggestedFix: null,
  evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
  cwe: "CWE-89",
});

export const NO_COVERAGE = new SweepCoverage({ clean: [], notChecked: [] });

/** A Workspace's book and every event decided on it, in order. */
export class Scenario {
  book: VulnerabilityBook = emptyBook;
  readonly log: Array<DomainEvent> = [];
  readonly history: Array<{ event: VulnerabilityEvent; occurredAt: string }> = [];
  /** The Constellations the decider reads the caller's pairing from; none by default. */
  graphs: ConstellationRecords = new Map();
  /** Which sessions act for one another; by default only a session for itself. */
  sameChain = (fixer: SessionId, sweeper: SessionId): boolean => fixer === sweeper;
  private tick = 0;

  /** Decide and fold; a refusal leaves the book as it was and answers its code. */
  send(caller: VulnerabilityCaller, command: VulnerabilityCommand): string | null {
    this.tick += 1;
    const at = new Date(Date.UTC(2026, 11, 4, 10, 0, this.tick)).toISOString();

    const paired = pairedSweeps(
      this.graphs,
      VulnerabilityCaller.$is("Agent")(caller) ? caller.sessionId : null
    );

    const projection =
      paired.visibility.sides.length === 0
        ? undefined
        : projectPairBook(paired.visibility, this.book, this.book.sweeps, this.history);

    const decided = Effect.runSync(
      Effect.result(
        decide(
          {
            book: this.book,
            workspaceId: WORKSPACE,
            caller,
            at,
            paired,
            projection,
            sameChain: this.sameChain,
          },
          command
        )
      )
    );

    if (Result.isFailure(decided)) return decided.failure.code;

    for (const event of decided.success) {
      this.log.push(event);

      if (isVulnerabilityEvent(event)) {
        this.history.push({ event, occurredAt: at });
        this.book = foldVulnerabilityEvent(this.book, event, at);
      }
    }

    return null;
  }

  start(caller: VulnerabilityCaller, scope = "the API") {
    return this.send(caller, VulnerabilityCommand.StartSweep({ scope }));
  }

  record(caller: VulnerabilityCaller, recorded: VulnerabilityDraft, known: number | null = null) {
    return this.send(
      caller,
      VulnerabilityCommand.Record({
        draft: recorded,
        fingerprints: fingerprintsOf(recorded, null),
        known: known === null ? null : v(known),
      })
    );
  }

  fix(caller: VulnerabilityCaller, number: number) {
    return this.send(
      caller,
      VulnerabilityCommand.Update({
        vulnerabilityId: v(number),
        evidence: null,
        suggestedFix: null,
        fix: { commit: "0a1b2c3d", note: null },
        proposeDismissal: null,
        links: [],
      })
    );
  }

  finish(caller: VulnerabilityCaller, noLongerFinds: ReadonlyArray<number> = []) {
    return this.send(
      caller,
      VulnerabilityCommand.FinishSweep({
        coverage: NO_COVERAGE,
        noLongerFinds: noLongerFinds.map(v),
      })
    );
  }

  /** A whole Sweep that records nothing and no longer finds `noLongerFinds`. */
  sweep(caller: VulnerabilityCaller, noLongerFinds: ReadonlyArray<number> = []) {
    return this.start(caller) ?? this.finish(caller, noLongerFinds);
  }

  /** The record `V-<number>` names now, following a merge. */
  at(number: number) {
    const found = resolveVulnerability(this.book, v(number));

    if (found === undefined) throw new Error(`V-${number} is not in the book`);

    return found;
  }
}
