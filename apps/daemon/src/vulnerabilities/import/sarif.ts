/**
 * A SARIF 2.1.0 report as an import (ENG-1087): each failing result a record, fingerprinted
 * by its `partialFingerprints` and `fingerprints`; Severity, CWE and texts from its rule.
 */
import {
  type Severity,
  SweepCoverage,
  SweepSource,
  VULNERABILITY_LIMITS,
  VulnerabilityDraft,
  VulnerabilityEvidence,
  VulnerabilityLocation,
} from "@polaris/protocol";
import { Effect, Predicate, Schema } from "effect";
import { fingerprintsOf } from "../fingerprint.ts";
import {
  dismissalReasonOf,
  scoreOf,
  severityOfLevel,
  severityOfScore,
  severityOfWord,
} from "./mapping.ts";
import { shortDigest, workspacePath } from "./paths.ts";
import {
  capped,
  clip,
  firstCwe,
  IMPORT_LIMITS,
  type ImportedRecord,
  type ImportedReport,
  type ImportedSuppression,
  importRefused,
} from "./report.ts";
import { type Result, type Rule, type Run, SarifLog } from "./sarifSchema.ts";

const LIMIT = VULNERABILITY_LIMITS;

/** Codex Security's own fingerprint: its findings.json and SARIF of one scan agree on it. */
export const CODEX_FINGERPRINT_KEY = "codexSecurity/v1";

export const codexFingerprint = (value: string) => `codex-security:${value}`;

/** What one run's results are read against. */
interface RunContext {
  readonly run: Run;
  readonly tool: string;
  readonly root: string | null;
}

const fail = "fail";

const ruleOf = ({ run }: RunContext, result: Result): Rule | undefined => {
  const component =
    result.rule?.toolComponent?.index === undefined
      ? run.tool.driver
      : run.tool.extensions?.[result.rule.toolComponent.index];

  const index = result.ruleIndex ?? result.rule?.index;
  const indexed = index === undefined ? undefined : component?.rules?.[index];

  if (indexed !== undefined) return indexed;
  const id = result.ruleId ?? result.rule?.id;

  return [run.tool.driver, ...(run.tool.extensions ?? [])]
    .flatMap((c) => c.rules ?? [])
    .find((rule) => rule.id === id);
};

/** The result's message: its text, or the rule's message string with its arguments filled in. */
const messageOf = (result: Result, rule: Rule | undefined): string | null => {
  const message = result.message;
  const direct = message?.text ?? message?.markdown;

  if (direct !== undefined || message?.id === undefined) return direct ?? null;
  const template = rule?.messageStrings?.[message.id]?.text ?? null;

  return (
    template?.replaceAll(/\{(\d+)\}/g, (_, n: string) => message.arguments?.[Number(n)] ?? "") ??
    null
  );
};

const baseOf = ({ run }: RunContext, baseId: string | undefined) =>
  baseId === undefined ? null : (run.originalUriBaseIds?.[baseId]?.uri ?? null);

const locationsOf = (context: RunContext, result: Result) => {
  const locations = (result.locations ?? []).flatMap((location) => {
    const physical = location.physicalLocation;
    const uri = physical?.artifactLocation?.uri;

    if (uri === undefined || uri.trim() === "") return [];

    const path = clip(
      workspacePath(uri, baseOf(context, physical?.artifactLocation?.uriBaseId), context.root),
      LIMIT.line
    );

    const start = physical?.region?.startLine;

    const lines =
      start === undefined || !Number.isInteger(start) || start < 1
        ? null
        : { start, end: Math.max(start, Math.trunc(physical?.region?.endLine ?? start)) };

    return path === null ? [] : [VulnerabilityLocation.cases.Code.make({ path, lines })];
  });

  return [...new Map(locations.map((l) => [JSON.stringify(l), l])).values()].slice(
    0,
    LIMIT.locations
  );
};

const snippetOf = (result: Result) =>
  result.locations?.[0]?.physicalLocation?.region?.snippet?.text ?? null;

/** Security-severity first (GitHub's bands), then the tool's own word, then the level. */
export const resultSeverity = (result: Result, rule: Rule | undefined): Severity => {
  const score =
    scoreOf(result.properties?.["security-severity"]) ??
    scoreOf(rule?.properties?.["security-severity"]);

  if (score !== null) return severityOfScore(score);

  return (
    severityOfWord(result.properties?.severity) ??
    severityOfLevel(result.level ?? rule?.defaultConfiguration?.level)
  );
};

const strings = (value: string | ReadonlyArray<string> | undefined): ReadonlyArray<string> => {
  if (value === undefined) return [];

  return Predicate.isString(value) ? [value] : value;
};

const cweOf = (result: Result, rule: Rule | undefined) =>
  firstCwe(
    [result.properties, rule?.properties].flatMap((bag) => [
      ...strings(bag?.cwe),
      ...strings(bag?.tags),
    ])
  );

/** A suppression that dismisses: accepted, or with no status (SARIF's default). */
export const suppressionOf = (result: Result): ImportedSuppression | null => {
  const accepted = result.suppressions?.find(
    (s) => s.status === undefined || s.status === "accepted"
  );

  if (accepted === undefined) return null;
  const justification = clip(accepted.justification, LIMIT.line);

  return { reason: dismissalReasonOf(justification), justification };
};

/** The tool's fingerprints, keyed by tool and rule so two tools' line hashes never meet. */
const fingerprintsFrom = (
  context: RunContext,
  result: Result,
  ruleId: string,
  fallback: ReadonlyArray<string>
) => {
  const tool = context.tool.toLowerCase();

  const given = Object.entries({ ...result.fingerprints, ...result.partialFingerprints }).map(
    ([key, value]) =>
      key === CODEX_FINGERPRINT_KEY
        ? codexFingerprint(value)
        : `sarif:${tool}:${ruleId}:${key}=${value}`
  );

  return given.length > 0 ? given : [`sarif:${tool}:${ruleId}:${shortDigest(fallback)}`];
};

const draftOf = (
  context: RunContext,
  result: Result,
  rule: Rule | undefined,
  ruleId: string,
  locations: ReadonlyArray<VulnerabilityLocation>
) => {
  const message = messageOf(result, rule);

  const title =
    clip(rule?.shortDescription?.text ?? rule?.name ?? message?.split("\n")[0], LIMIT.title) ??
    clip(ruleId, LIMIT.title) ??
    "Result";

  const attackScenario =
    clip(rule?.fullDescription?.text ?? rule?.fullDescription?.markdown, LIMIT.text) ??
    `${context.tool} reported ${ruleId} here; its report states no attack scenario.`;

  const help = clip(rule?.help?.text ?? rule?.help?.markdown, LIMIT.text);

  return {
    title,
    severity: resultSeverity(result, rule),
    locations,
    description: clip(message, LIMIT.text) ?? title,
    attackScenario,
    suggestedFix: help === attackScenario ? null : help,
    evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
    cwe: cweOf(result, rule),
  };
};

const decodeDraft = Schema.decodeUnknownEffect(VulnerabilityDraft);

/** One failing result as a record; null when it isn't one (another kind, no location). */
const recordOf = (context: RunContext, result: Result, n: number) =>
  Effect.gen(function* () {
    const rule = ruleOf(context, result);
    const ruleId = clip(result.ruleId ?? result.rule?.id ?? rule?.id, LIMIT.line) ?? "unknown";
    const locations = locationsOf(context, result);
    const [first] = locations;

    if (first === undefined) return null;

    const draft = yield* decodeDraft(draftOf(context, result, rule, ruleId, locations)).pipe(
      Effect.mapError(() =>
        importRefused(
          `Result ${n + 1} of ${context.tool} (${ruleId}) can't be recorded as a Vulnerability`,
          "Check the report is SARIF 2.1.0 as the tool wrote it."
        )
      )
    );

    const snippet = snippetOf(result);
    const fallback = [JSON.stringify(first), snippet ?? "", messageOf(result, rule) ?? ""];

    const byCode =
      snippet === null ? [] : fingerprintsOf(draft, snippet).filter((f) => f.includes(":c:"));

    return {
      draft,
      fingerprints: [...fingerprintsFrom(context, result, ruleId, fallback), ...byCode],
      suppression: suppressionOf(result),
    } satisfies ImportedRecord;
  });

/** What the runs checked clean (artifacts without results) and what they could not check. */
const coverageOf = (contexts: ReadonlyArray<RunContext>, flagged: ReadonlySet<string>) => {
  const clean = contexts.flatMap((context) =>
    (context.run.artifacts ?? []).flatMap(({ location }) => {
      const uri = location?.uri;

      if (uri === undefined) return [];
      const path = workspacePath(uri, baseOf(context, location?.uriBaseId), context.root);

      return flagged.has(path) ? [] : [path];
    })
  );

  const notChecked = contexts.flatMap((context) =>
    (context.run.invocations ?? []).flatMap((invocation) => [
      ...(invocation.executionSuccessful === false
        ? [`${context.tool} did not finish its run`]
        : []),
      ...(invocation.toolExecutionNotifications ?? [])
        .filter((n) => n.level === "error")
        .map((n) => `${context.tool}: ${n.message?.text ?? "an error"}`),
    ])
  );

  return new SweepCoverage({ clean: capped(clean), notChecked: capped(notChecked) });
};

const toolOf = (run: Run) => clip(run.tool.driver.name, LIMIT.line) ?? "SARIF";

const decodeLog = Schema.decodeUnknownEffect(SarifLog);

export interface SarifInput {
  /** The parsed JSON. */
  readonly json: Schema.Json;
  /** The Workspace's root, to make absolute paths relative. */
  readonly root: string | null;
  readonly digest: string;
  /** The file as the user or agent named it, for the Sweep's scope. */
  readonly label: string;
}

/** A SARIF log as an import, or why it is refused whole. */
export const readSarif = (input: SarifInput) =>
  Effect.gen(function* () {
    const log = yield* decodeLog(input.json).pipe(
      Effect.mapError(() =>
        importRefused(
          `${input.label} is not a SARIF 2.1.0 log`,
          "Import a .sarif file as the scanner wrote it, or a Codex Security scan directory."
        )
      )
    );

    const contexts = log.runs.map((run) => ({ run, tool: toolOf(run), root: input.root }));
    const total = log.runs.reduce((n, run) => n + (run.results?.length ?? 0), 0);

    if (total > IMPORT_LIMITS.results)
      return yield* importRefused(
        `${input.label} holds ${total} results; an import takes at most ${IMPORT_LIMITS.results}`,
        "Split the scan, or filter it to security results first."
      );

    const records: Array<ImportedRecord> = [];
    const absent: Array<ReadonlyArray<string>> = [];
    let skipped = 0;

    for (const context of contexts)
      for (const [n, result] of (context.run.results ?? []).entries()) {
        const record = (result.kind ?? fail) === fail ? yield* recordOf(context, result, n) : null;

        if (record === null) skipped += 1;
        else if (result.baselineState === "absent") absent.push(record.fingerprints);
        else records.push(record);
      }

    const flagged = new Set(
      records.flatMap((r) =>
        r.draft.locations.flatMap((l) => (VulnerabilityLocation.guards.Code(l) ? [l.path] : []))
      )
    );

    const tools = [...new Set(contexts.map((c) => c.tool))];
    const driver = log.runs[0]?.tool.driver;
    const category = log.runs.find((run) => run.automationDetails?.id)?.automationDetails?.id;
    const tool = tools.join(" + ") || "SARIF";

    return {
      source: new SweepSource({
        tool,
        version: driver?.semanticVersion ?? driver?.version ?? null,
        category: category ?? null,
        format: "sarif",
        digest: input.digest,
      }),
      scope: clip(`${tool} report ${input.label}`, LIMIT.line) ?? tool,
      records,
      coverage: coverageOf(contexts, flagged),
      absent,
      complete: true,
      skipped,
    } satisfies ImportedReport;
  });
