/**
 * A scanner's report as the importer reads it (ENG-1087): records ready for the decider, the
 * coverage, and what the report says is gone. Every text is already clipped to V1's limits.
 */
import {
  type DismissalReason,
  SweepCoverage,
  type SweepSource,
  VULNERABILITY_LIMITS,
  type VulnerabilityDraft,
  VulnerabilityRefused,
} from "@polaris/protocol";

/** What one import may hold; more is refused whole, never half-imported. */
export const IMPORT_LIMITS = {
  /** Each file read. */
  bytes: 32 * 1024 * 1024,
  /** Results in one report, kept or skipped. */
  results: 5000,
  /** Records after skipping, each one event in the import's single commit. */
  records: 1000,
} as const;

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
  /** Fingerprints of results the report marks absent (SARIF `baselineState`). */
  readonly absent: ReadonlyArray<ReadonlyArray<string>>;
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

/** `text` cut to `limit` characters, ending in an ellipsis when cut; null when blank. */
export const clip = (text: string | null | undefined, limit: number): string | null => {
  const trimmed = (text ?? "").trim();

  if (trimmed === "") return null;

  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit - 1).trimEnd()}…`;
};

/** At most V1's coverage entries, the last saying how many more there were. */
export const capped = (entries: ReadonlyArray<string>): ReadonlyArray<string> => {
  const lines = [
    ...new Set(entries.flatMap((entry) => clip(entry, VULNERABILITY_LIMITS.line) ?? [])),
  ];

  const max = VULNERABILITY_LIMITS.coverage;

  if (lines.length <= max) return lines;

  return [...lines.slice(0, max - 1), `… and ${lines.length - max + 1} more`];
};

/** The first CWE named in `texts` (`CWE-89`, `external/cwe/cwe-89`), as V1 writes it. */
export const firstCwe = (texts: ReadonlyArray<string>): string | null => {
  for (const text of texts) {
    const match = /cwe[-/ ]?0*([1-9]\d{0,5})(?!\d)/i.exec(text);

    if (match?.[1] !== undefined) return `CWE-${match[1]}`;
  }

  return null;
};
