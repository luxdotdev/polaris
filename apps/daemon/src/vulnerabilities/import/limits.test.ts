import { describe, expect, test } from "bun:test";
import { VULNERABILITY_LIMITS } from "@polaris/protocol";
import { Effect, Result } from "effect";
import { readCodexSecurity } from "./codexSecurity.ts";
import { asJson } from "./import.testing.ts";
import { IMPORT_LIMITS } from "./report.ts";
import { readSarif } from "./sarif.ts";

const LIMIT = VULNERABILITY_LIMITS;

const long = (n: number) => "x".repeat(n);

const at = (path: string, line: number) => ({
  physicalLocation: { artifactLocation: { uri: path }, region: { startLine: line } },
});

interface Report {
  tool?: string;
  version?: string;
  category?: string;
  ruleText?: string;
  message?: string;
  locations?: number;
  path?: string;
  fingerprints?: Record<string, string>;
  justification?: string;
  artifacts?: ReadonlyArray<string>;
}

/** A one-result log, each part of it as `report` says. */
const sarifLog = (report: Report) =>
  asJson({
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: report.tool ?? "Semgrep OSS",
            version: report.version ?? "1.0.0",
            rules: [
              {
                id: "r",
                shortDescription: { text: "Rule" },
                fullDescription: { text: report.ruleText },
              },
            ],
          },
        },
        automationDetails: { id: report.category ?? "semgrep/ci/" },
        artifacts: (report.artifacts ?? []).map((uri) => ({ location: { uri } })),
        results: [
          {
            ruleId: "r",
            ruleIndex: 0,
            message: { text: report.message ?? "A result." },
            locations: Array.from({ length: report.locations ?? 1 }, (_, n) =>
              at(report.path ?? "src/a.ts", n + 1)
            ),
            partialFingerprints: report.fingerprints ?? { "matchBasedId/v1": "a" },
            suppressions:
              report.justification === undefined
                ? undefined
                : [{ kind: "external", justification: report.justification }],
          },
        ],
      },
    ],
  });

const readLog = (report: Report) =>
  Effect.runSync(
    Effect.result(
      readSarif({ json: sarifLog(report), root: "/repo", digest: "d", label: "r.sarif" })
    )
  );

const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, "v"]));

const files = (n: number) => Array.from({ length: n }, (_, i) => `src/clean-${i}.ts`);

describe("a SARIF field over its limit refuses the import whole, naming it", () => {
  const CASES: ReadonlyArray<readonly [string, Report, string]> = [
    [
      "a fingerprint",
      { fingerprints: { k: long(IMPORT_LIMITS.fingerprint + 1) } },
      "a fingerprint is",
    ],
    [
      "a fingerprint's key",
      { fingerprints: { [long(IMPORT_LIMITS.fingerprint + 1)]: "v" } },
      "a fingerprint's key",
    ],
    [
      "fingerprints",
      { fingerprints: many(IMPORT_LIMITS.fingerprints + 1) },
      "fingerprints has 17 entries",
    ],
    ["the tool's name", { tool: long(IMPORT_LIMITS.source + 1) }, "the tool's name"],
    ["the tool's version", { version: long(IMPORT_LIMITS.source + 1) }, "the tool's version"],
    ["the category", { category: long(IMPORT_LIMITS.source + 1) }, "the run's category"],
    ["locations", { locations: LIMIT.locations + 1 }, "locations has 21 entries"],
    ["a path", { path: long(LIMIT.line + 1) }, "a location's path"],
    ["the message", { message: long(LIMIT.text + 1) }, "its message is 8001 characters"],
    ["the rule's description", { ruleText: long(LIMIT.text + 1) }, "its rule's description"],
    ["a justification", { justification: long(LIMIT.line + 1) }, "a justification"],
    [
      "the coverage",
      { artifacts: files(LIMIT.coverage + 1) },
      "files checked clean has 201 entries",
    ],
    ["a coverage entry", { artifacts: [long(LIMIT.line + 1)] }, "files checked clean is"],
  ];

  for (const [name, report, field] of CASES)
    test(name, () => {
      const result = readLog(report);

      if (Result.isSuccess(result)) throw new Error("the import was read");
      expect(result.failure.code).toBe("E-IMPORT");
      expect(result.failure.message).toContain(field);
    });

  test("at every limit, each field is taken whole", () => {
    const message = long(LIMIT.text);
    const fingerprint = long(IMPORT_LIMITS.fingerprint);

    const result = readLog({
      message,
      locations: LIMIT.locations,
      fingerprints: { ...many(IMPORT_LIMITS.fingerprints - 1), k: fingerprint },
      artifacts: files(LIMIT.coverage),
      version: long(IMPORT_LIMITS.source),
    });

    if (Result.isFailure(result)) throw new Error(result.failure.message);
    const [record] = result.success.records;
    expect(record?.draft.description).toBe(message);
    expect(record?.draft.locations).toHaveLength(LIMIT.locations);
    expect(result.success.coverage.clean).toHaveLength(LIMIT.coverage);
  });
});

/** What a test's finding says beyond its title and location. */
interface FindingFields {
  readonly title?: string;
  readonly summary?: string;
  readonly fingerprints?: { readonly primary: string };
}

interface CoverageFields {
  readonly completeness: string;
  readonly surfaces?: ReadonlyArray<{ readonly label: string; readonly disposition: string }>;
}

const codexScan = (
  finding: FindingFields,
  coverage: CoverageFields | null = null,
  version = "1.0.0"
) =>
  Effect.runSync(
    Effect.result(
      readCodexSecurity({
        findings: asJson({
          documentType: "codex-security.findings",
          findings: [
            { title: "Title", locations: [{ path: "src/a.ts", startLine: 1 }], ...finding },
          ],
        }),
        coverage:
          coverage === null
            ? null
            : asJson({ documentType: "codex-security.coverage", ...coverage }),
        manifest: asJson({
          documentType: "codex-security.scan-manifest",
          scan: { producer: { version } },
        }),
        root: "/repo",
        digest: "d",
        label: "scan",
      })
    )
  );

describe("a Codex Security field over its limit refuses the import whole, naming it", () => {
  const surfaces = files(LIMIT.coverage + 1).map((label) => ({
    label,
    disposition: "no_issue_found",
  }));

  const CASES: ReadonlyArray<readonly [string, ReturnType<typeof codexScan>, string]> = [
    ["the title", codexScan({ title: long(LIMIT.title + 1) }), "finding 1: its title"],
    ["the summary", codexScan({ summary: long(LIMIT.text + 1) }), "its summary"],
    [
      "the fingerprint",
      codexScan({ fingerprints: { primary: long(IMPORT_LIMITS.fingerprint) } }),
      "its fingerprint",
    ],
    [
      "the plugin's version",
      codexScan({}, null, long(IMPORT_LIMITS.source + 1)),
      "the plugin's version",
    ],
    [
      "the coverage",
      codexScan({}, { completeness: "complete", surfaces }),
      "surfaces checked clean has 201",
    ],
  ];

  for (const [name, result, field] of CASES)
    test(name, () => {
      if (Result.isSuccess(result)) throw new Error("the import was read");
      expect(result.failure.code).toBe("E-IMPORT");
      expect(result.failure.message).toContain(field);
    });
});
