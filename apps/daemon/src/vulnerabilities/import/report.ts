/**
 * A scanner's report as the importer reads it (ENG-1087): records ready for the decider, the
 * coverage, and what the report says is gone. Every text is within V1's limits, never clipped.
 */
import {
  type DismissalReason,
  SweepCoverage,
  type SweepSource,
  VULNERABILITY_LIMITS,
  type VulnerabilityDraft,
  VulnerabilityRefused,
} from "@polaris/protocol";

/** What one import may hold; more is refused whole, never half-imported or clipped. */
export const IMPORT_LIMITS = {
  /** Each file read. */
  bytes: 32 * 1024 * 1024,
  /** Results in one report, kept or skipped. */
  results: 5000,
  /** Records after skipping, each one event in the import's single commit. */
  records: 1000,
  /** Fingerprints one result gives. */
  fingerprints: 16,
  /** A fingerprint as given (its key and its value) and as stored. */
  fingerprint: 256,
  /** The source's tool, version and category. */
  source: 128,
  /**
   * The Workspace's list after the import, as JSON: a feed's snapshot carries it whole in one
   * frame (16 MiB at most), so an import that would pass this is refused.
   */
  listBytes: 8 * 1024 * 1024,
} as const;

/** The tool name Codex Security's reports carry, in its SARIF driver and as an import's source. */
export const CODEX_TOOL = "Codex Security";

/** Codex Security's own fingerprint: its findings.json and SARIF of one scan agree on it. */
export const codexFingerprint = (value: string) => `codex-security:${value}`;

/** A suppression that dismisses (SARIF `suppressions` with status accepted). */
export interface ImportedSuppression {
  readonly reason: DismissalReason;
  readonly justification: string | null;
}

export interface ImportedRecord {
  readonly draft: VulnerabilityDraft;
  /** Matched against the Workspace's records; one of them matching is a find of that record. */
  readonly fingerprints: ReadonlyArray<string>;
  readonly suppression: ImportedSuppression | null;
}

export interface ImportedReport {
  readonly source: SweepSource;
  /** The Sweep's scope: what was scanned, as the report names it. */
  readonly scope: string;
  readonly records: ReadonlyArray<ImportedRecord>;
  readonly coverage: SweepCoverage;
  /** Results the report marks absent (SARIF `baselineState`), matched as a find would be. */
  readonly absent: ReadonlyArray<ImportedRecord>;
  /**
   * The report covers everything its tool checks: an Open record an earlier import of the same
   * tool found and this one lacks is no longer found. A partial scan says nothing of absences.
   */
  readonly complete: boolean;
  readonly skipped: number;
}

/** A refused import: nothing of it is recorded. */
export const importRefused = (message: string, fix: string) =>
  new VulnerabilityRefused({ code: "E-IMPORT", message, fix });

/**
 * The limits a report is read against: each field is taken whole or not at all, and the first
 * one over its limit refuses the import, naming the field and the limit. A field over its limit
 * reads as absent meanwhile, so nothing is built from it before the refusal.
 */
export class Fit {
  overflow: string | null = null;

  /** `text` trimmed; null when blank, or when over `limit` characters, an overflow of `field`. */
  text(text: string | null | undefined, limit: number, field: string): string | null {
    const trimmed = (text ?? "").trim();

    if (trimmed === "") return null;

    if (trimmed.length <= limit) return trimmed;
    this.over(`${field} is ${trimmed.length} characters; an import takes at most ${limit}`);

    return null;
  }

  /** `items` as given; none when more than `limit` of them, an overflow of `field`. */
  count<T>(items: ReadonlyArray<T>, limit: number, field: string): ReadonlyArray<T> {
    if (items.length <= limit) return items;
    this.over(`${field} has ${items.length} entries; an import takes at most ${limit}`);

    return [];
  }

  /** Coverage entries, each a line, without repeats, at most V1's count. */
  entries(entries: ReadonlyArray<string>, field: string): ReadonlyArray<string> {
    const lines = [
      ...new Set(entries.flatMap((e) => this.text(e, VULNERABILITY_LIMITS.line, field) ?? [])),
    ];

    return this.count(lines, VULNERABILITY_LIMITS.coverage, field);
  }

  private over(message: string) {
    this.overflow ??= message;
  }

  /** The refusal of `label` when a field went over its limit. */
  refusal(label: string) {
    return this.overflow === null
      ? null
      : importRefused(
          `Can't import ${label}: ${this.overflow}`,
          "Nothing of it was imported. Filter or split the report so each field fits, then import it again."
        );
  }
}

/** The first CWE named in `texts` (`CWE-89`, `external/cwe/cwe-89`), as V1 writes it. */
export const firstCwe = (texts: ReadonlyArray<string>): string | null => {
  for (const text of texts) {
    const match = /cwe[-/ ]?0*([1-9]\d{0,5})(?!\d)/i.exec(text);

    if (match?.[1] !== undefined) return `CWE-${match[1]}`;
  }

  return null;
};
