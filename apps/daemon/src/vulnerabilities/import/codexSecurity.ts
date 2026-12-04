/**
 * A Codex Security scan as an import (ENG-1087): `findings.json` gives the records,
 * `coverage.json` the coverage and `scan-manifest.json` the plugin's version. The scan's own
 * fingerprint matches its `results.sarif`, so either import of one scan finds the same records.
 */
import {
  EvidenceAttachment,
  type Severity,
  SweepCoverage,
  SweepSource,
  VULNERABILITY_LIMITS,
  VulnerabilityDraft,
  VulnerabilityEvidence,
  VulnerabilityLocation,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { fingerprintsOf } from "../fingerprint.ts";
import { severityOfWord } from "./mapping.ts";
import { workspacePath } from "./paths.ts";
import {
  capped,
  clip,
  firstCwe,
  IMPORT_LIMITS,
  type ImportedRecord,
  type ImportedReport,
  importRefused,
} from "./report.ts";
import { codexFingerprint } from "./sarif.ts";

const LIMIT = VULNERABILITY_LIMITS;

const Str = Schema.optionalKey(Schema.String);

const Int = Schema.optionalKey(Schema.Number);

const Strings = Schema.optionalKey(Schema.Array(Schema.String));

const Place = Schema.Struct({ path: Str, startLine: Int, endLine: Int, code: Str });

const Finding = Schema.Struct({
  findingId: Str,
  title: Schema.String,
  summary: Str,
  severity: Schema.optionalKey(Schema.Struct({ level: Str })),
  taxonomy: Schema.optionalKey(Schema.Struct({ cwe: Strings })),
  locations: Schema.optionalKey(Schema.Array(Place)),
  codeEvidence: Schema.optionalKey(Schema.Array(Place)),
  attackPath: Schema.optionalKey(Schema.Struct({ summary: Str })),
  rootCause: Schema.optionalKey(Schema.Struct({ summary: Str })),
  remediation: Str,
  fingerprints: Schema.optionalKey(Schema.Struct({ primary: Str })),
  validation: Schema.optionalKey(Schema.Struct({ status: Str, method: Str, summary: Str })),
});

type Finding = typeof Finding.Type;

export const CodexFindings = Schema.Struct({
  documentType: Schema.Literal("codex-security.findings"),
  scanId: Str,
  findings: Schema.Array(Finding),
});

export const CodexCoverage = Schema.Struct({
  documentType: Schema.Literal("codex-security.coverage"),
  completeness: Str,
  surfaces: Schema.optionalKey(Schema.Array(Schema.Struct({ label: Str, disposition: Str }))),
  deferred: Schema.optionalKey(
    Schema.Array(Schema.Struct({ reason: Str, paths: Strings, id: Str }))
  ),
  explicitExclusions: Schema.optionalKey(Schema.Array(Schema.Struct({ pattern: Str }))),
});

type CodexCoverage = typeof CodexCoverage.Type;

export const CodexManifest = Schema.Struct({
  documentType: Schema.Literal("codex-security.scan-manifest"),
  scan: Schema.optionalKey(
    Schema.Struct({
      id: Str,
      producer: Schema.optionalKey(Schema.Struct({ version: Str })),
      target: Schema.optionalKey(Schema.Struct({ displayName: Str })),
    })
  ),
});

type CodexManifest = typeof CodexManifest.Type;

export const CODEX_TOOL = "Codex Security";

/** Codex Security's severities, `informational` as Low; Medium when it names none. */
const severityOf = (finding: Finding): Severity => {
  const level = finding.severity?.level?.trim().toLowerCase();

  return level === "informational" ? "low" : (severityOfWord(level) ?? "medium");
};

const locationsOf = (finding: Finding, root: string | null) => {
  const places = [...(finding.locations ?? []), ...(finding.codeEvidence ?? [])];

  const locations = places.flatMap(({ path, startLine, endLine }) => {
    const where = path === undefined ? null : clip(workspacePath(path, null, root), LIMIT.line);

    const lines =
      startLine === undefined || !Number.isInteger(startLine) || startLine < 1
        ? null
        : { start: startLine, end: Math.max(startLine, Math.trunc(endLine ?? startLine)) };

    return where === null ? [] : [VulnerabilityLocation.cases.Code.make({ path: where, lines })];
  });

  return [...new Map(locations.map((l) => [JSON.stringify(l), l])).values()].slice(
    0,
    LIMIT.locations
  );
};

/** Proved when Codex Security validated it, with its validation as the excerpt. */
const evidenceOf = (finding: Finding) => {
  const validation = finding.validation;

  const excerpt = clip(
    [validation?.method, validation?.summary].filter((t) => t !== undefined).join("\n\n"),
    LIMIT.text
  );

  if (validation?.status !== "validated" || excerpt === null)
    return VulnerabilityEvidence.cases.Reasoned.make({});

  return VulnerabilityEvidence.cases.Proved.make({
    attachments: [
      EvidenceAttachment.cases.Transcript.make({
        sessionId: null,
        turnId: null,
        excerpt: clip(`${CODEX_TOOL}: ${excerpt}`, LIMIT.text) ?? excerpt,
      }),
    ],
  });
};

const decodeDraft = Schema.decodeUnknownEffect(VulnerabilityDraft);

const recordOf = (finding: Finding, n: number, root: string | null) =>
  Effect.gen(function* () {
    const locations = locationsOf(finding, root);

    if (locations.length === 0) return null;
    const title = clip(finding.title, LIMIT.title) ?? "Codex Security finding";

    const description = clip(finding.summary ?? finding.rootCause?.summary, LIMIT.text) ?? title;

    const draft = yield* decodeDraft({
      title,
      severity: severityOf(finding),
      locations,
      description,
      attackScenario: clip(finding.attackPath?.summary, LIMIT.text) ?? description,
      suggestedFix: clip(finding.remediation, LIMIT.text),
      evidence: evidenceOf(finding),
      cwe: firstCwe(finding.taxonomy?.cwe ?? []),
    }).pipe(
      Effect.mapError(() =>
        importRefused(
          `Finding ${n + 1} of the Codex Security scan can't be recorded as a Vulnerability`,
          "Import the scan as the plugin wrote it."
        )
      )
    );

    const own = finding.fingerprints?.primary ?? finding.findingId;
    const code = finding.codeEvidence?.find((e) => e.code !== undefined)?.code ?? null;

    return {
      draft,
      fingerprints: [
        ...(own === undefined ? [] : [codexFingerprint(own)]),
        ...fingerprintsOf(draft, code),
      ],
      suppression: null,
    } satisfies ImportedRecord;
  });

const CLEAN = new Set(["no_issue_found", "rejected"]);

/** Surfaces it found nothing in are clean; deferred, excluded and follow-up ones not checked. */
const coverageOf = (coverage: CodexCoverage | null) => {
  if (coverage === null) return new SweepCoverage({ clean: [], notChecked: [] });
  const surfaces = coverage.surfaces ?? [];
  const label = (s: (typeof surfaces)[number]) => (s.label === undefined ? [] : [s.label]);

  return new SweepCoverage({
    clean: capped(surfaces.filter((s) => CLEAN.has(s.disposition ?? "")).flatMap(label)),
    notChecked: capped([
      ...surfaces.filter((s) => s.disposition === "needs_follow_up").flatMap(label),
      ...(coverage.deferred ?? []).flatMap((d) =>
        d.paths !== undefined && d.paths.length > 0 ? d.paths : (d.reason ?? d.id ?? [])
      ),
      ...(coverage.explicitExclusions ?? []).flatMap((e) => e.pattern ?? []),
    ]),
  });
};

export interface CodexInput {
  readonly findings: Schema.Json;
  readonly coverage: Schema.Json | null;
  readonly manifest: Schema.Json | null;
  readonly root: string | null;
  readonly digest: string;
  readonly label: string;
}

const decoded = <S extends Schema.Decoder<unknown>>(schema: S, json: Schema.Json, name: string) =>
  Schema.decodeUnknownEffect(schema)(json).pipe(
    Effect.mapError(() =>
      importRefused(
        `${name} is not a Codex Security ${name.replace(/\.json$/, "").replace("scan-", "")} document`,
        "Import the scan directory as the Codex Security plugin wrote it."
      )
    )
  );

/** A Codex Security scan as an import, or why it is refused whole. */
export const readCodexSecurity = (input: CodexInput) =>
  Effect.gen(function* () {
    const findings = yield* decoded(CodexFindings, input.findings, "findings.json");

    const coverage =
      input.coverage === null
        ? null
        : yield* decoded(CodexCoverage, input.coverage, "coverage.json");

    const manifest: CodexManifest | null =
      input.manifest === null
        ? null
        : yield* decoded(CodexManifest, input.manifest, "scan-manifest.json");

    if (findings.findings.length > IMPORT_LIMITS.results)
      return yield* importRefused(
        `The scan holds ${findings.findings.length} findings; an import takes at most ${IMPORT_LIMITS.results}`,
        "Split the scan."
      );

    const records: Array<ImportedRecord> = [];
    let skipped = 0;

    for (const [n, finding] of findings.findings.entries()) {
      const record = yield* recordOf(finding, n, input.root);

      if (record === null) skipped += 1;
      else records.push(record);
    }

    const target = manifest?.scan?.target?.displayName;
    const partial = coverage?.completeness === "partial" ? ", partial" : "";

    return {
      source: new SweepSource({
        tool: CODEX_TOOL,
        version: manifest?.scan?.producer?.version ?? null,
        // Each scan has its own id; scans of one Workspace are one kind of analysis.
        category: null,
        format: "codex-security",
        digest: input.digest,
      }),
      scope:
        clip(`${CODEX_TOOL} scan of ${target ?? input.label}${partial}`, LIMIT.line) ?? CODEX_TOOL,
      records,
      coverage: coverageOf(coverage),
      absent: [],
      complete: coverage?.completeness === "complete",
      skipped,
    } satisfies ImportedReport;
  });
