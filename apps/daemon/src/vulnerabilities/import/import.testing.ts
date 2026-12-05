/** Synthetic reports for the import tests, read through the real parsers (ENG-1087). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, type Schema } from "effect";
import { type VulnerabilityCaller, VulnerabilityCommand } from "../commands.ts";
import type { Scenario } from "../decider.testing.ts";
import { readCodexSecurity } from "./codexSecurity.ts";
import type { ImportedReport } from "./report.ts";
import { readSarif } from "./sarif.ts";

export const FIXTURES = join(import.meta.dir, "fixtures");

export const fixtureJson = (...path: ReadonlyArray<string>): Schema.Json => {
  const text = readFileSync(join(FIXTURES, ...path), "utf8");

  // SAFETY: JSON.parse answers JSON values only.
  return JSON.parse(text) as Schema.Json;
};

/** A SARIF log read as an import; `digest` stands for the file's content. */
export const sarif = (json: Schema.Json, digest = "digest-1", root: string | null = "/repo") =>
  Effect.runSync(readSarif({ json, root, digest, label: "report.sarif" }));

/** The fixture Codex Security scan read as an import. */
export const codexScan = (
  digest = "codex-1",
  coverage: Schema.Json = fixtureJson("codex-scan", "coverage.json")
) =>
  Effect.runSync(
    readCodexSecurity({
      findings: fixtureJson("codex-scan", "findings.json"),
      coverage,
      manifest: fixtureJson("codex-scan", "scan-manifest.json"),
      root: "/repo",
      digest,
      label: "codex-scan",
    })
  );

/** Decide `report` as `caller`'s import on the scenario's book; the refusal's code, or null. */
export const importInto = (s: Scenario, caller: VulnerabilityCaller, report: ImportedReport) =>
  s.send(caller, VulnerabilityCommand.Import({ report }));

/** What a synthetic result says; each field left out is left out of the SARIF too. */
export interface Flagged {
  readonly level?: string;
  readonly score?: string;
  readonly ruleScore?: string;
  readonly word?: string;
  readonly ruleLevel?: string;
  readonly justification?: string;
  readonly status?: string;
  readonly kind?: string;
  readonly baselineState?: string;
  readonly fingerprint?: string;
  /** The fingerprint's key; `matchBasedId/v1` by default. */
  readonly fingerprintKey?: string;
  readonly cwe?: string;
  readonly path?: string;
  /** The result's line; 10 past its number by default. */
  readonly line?: number;
  /** The rule's number; the result's own by default. */
  readonly rule?: number;
}

/** The document as a scanner writes it: fields left undefined are dropped. */
export const asJson = <Document>(value: Document) => {
  // SAFETY: JSON.parse answers JSON values only.
  return JSON.parse(JSON.stringify(value)) as Schema.Json;
};

const ruleOf = (flagged: Flagged, n: number) => ({
  id: `rule-${n}`,
  shortDescription: { text: `Rule ${n}` },
  defaultConfiguration: flagged.ruleLevel === undefined ? undefined : { level: flagged.ruleLevel },
  properties: {
    "security-severity": flagged.ruleScore,
    tags: flagged.cwe === undefined ? undefined : [flagged.cwe],
  },
});

const resultOf = (flagged: Flagged, n: number) => ({
  ruleId: `rule-${flagged.rule ?? n}`,
  ruleIndex: flagged.rule ?? n,
  level: flagged.level,
  kind: flagged.kind,
  baselineState: flagged.baselineState,
  message: { text: `Result ${n}` },
  locations: [
    {
      physicalLocation: {
        artifactLocation: { uri: flagged.path ?? `src/file-${n}.ts` },
        region: { startLine: flagged.line ?? 10 + n },
      },
    },
  ],
  partialFingerprints: {
    [flagged.fingerprintKey ?? "matchBasedId/v1"]: flagged.fingerprint ?? `fp-${n}`,
  },
  properties: { "security-severity": flagged.score, severity: flagged.word },
  suppressions:
    flagged.justification === undefined && flagged.status === undefined
      ? undefined
      : [{ kind: "external", status: flagged.status, justification: flagged.justification }],
});

/** A one-run log, Semgrep's by default, with a rule per result. */
export const log = (
  results: ReadonlyArray<Flagged>,
  category = "semgrep/ci/",
  tool = "Semgrep OSS"
): Schema.Json =>
  asJson({
    version: "2.1.0",
    runs: [
      {
        tool: { driver: { name: tool, rules: results.map(ruleOf) } },
        automationDetails: { id: category },
        results: results.map(resultOf),
      },
    ],
  });
