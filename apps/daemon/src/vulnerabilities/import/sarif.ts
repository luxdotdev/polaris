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
  CODEX_TOOL,
  codexFingerprint,
  firstCwe,
  Fit,
  IMPORT_LIMITS,
  type ImportedRecord,
  type ImportedReport,
  type ImportedSuppression,
  importRefused,
} from "./report.ts";
import { type Result, type Rule, type Run, SarifLog } from "./sarifSchema.ts";

const LIMIT = VULNERABILITY_LIMITS;

/** Codex Security's fingerprint key; only a Codex Security run's results are taken at their word. */
export const CODEX_FINGERPRINT_KEY = "codexSecurity/v1";

/** What one run's results are read against. */
interface RunContext {
  readonly run: Run;
  readonly tool: string;
  readonly root: string | null;
  /** The run is Codex Security's, whose fingerprints are its findings.json's. */
  readonly codex: boolean;
  readonly fit: Fit;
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

const locationsOf = (context: RunContext, result: Result, at: string) => {
  const locations = (result.locations ?? []).flatMap((location) => {
    const physical = location.physicalLocation;
    const uri = physical?.artifactLocation?.uri;

    if (uri === undefined || uri.trim() === "") return [];

    const path = context.fit.text(
      workspacePath(uri, baseOf(context, physical?.artifactLocation?.uriBaseId), context.root),
      LIMIT.line,
      `${at}: a location's path`
    );

    const start = physical?.region?.startLine;

    const lines =
      start === undefined || !Number.isInteger(start) || start < 1
        ? null
        : { start, end: Math.max(start, Math.trunc(physical?.region?.endLine ?? start)) };

    return path === null ? [] : [VulnerabilityLocation.cases.Code.make({ path, lines })];
  });

  const unique = [...new Map(locations.map((l) => [JSON.stringify(l), l])).values()];

  return context.fit.count(unique, LIMIT.locations, `${at}: locations`);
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
export const suppressionOf = (result: Result, fit: Fit, at: string): ImportedSuppression | null => {
  const accepted = result.suppressions?.find(
    (s) => s.status === undefined || s.status === "accepted"
  );

  if (accepted === undefined) return null;
  const justification = fit.text(accepted.justification, LIMIT.line, `${at}: a justification`);

  return { reason: dismissalReasonOf(justification), justification };
};

/**
 * The tool's fingerprints, digested with its name and rule so two tools' hashes never meet, and
 * `codexSecurity/v1` as Codex Security's own only in a Codex Security run.
 */
const fingerprintsFrom = (
  context: RunContext,
  result: Result,
  ruleId: string,
  fallback: ReadonlyArray<string>,
  at: string
) => {
  const { fit } = context;
  const tool = context.tool.toLowerCase();

  const entries = fit.count(
    Object.entries({ ...result.fingerprints, ...result.partialFingerprints }),
    IMPORT_LIMITS.fingerprints,
    `${at}: fingerprints`
  );

  const given = entries.map(([key, value]) => {
    fit.text(key, IMPORT_LIMITS.fingerprint, `${at}: a fingerprint's key`);
    fit.text(value, IMPORT_LIMITS.fingerprint, `${at}: a fingerprint`);

    return context.codex && key === CODEX_FINGERPRINT_KEY
      ? codexFingerprint(value)
      : `sarif:${tool}:${shortDigest([ruleId, key, value])}`;
  });

  return given.length > 0 ? given : [`sarif:${tool}:${shortDigest([ruleId, ...fallback])}`];
};

/** The message's first line when it fits a title; the message itself is the description. */
const headingOf = (message: string | null) => {
  const line = message?.split("\n")[0]?.trim();

  return line !== undefined && line.length <= LIMIT.title ? line : undefined;
};

const draftOf = (
  context: RunContext,
  result: Result,
  rule: Rule | undefined,
  ruleId: string,
  locations: ReadonlyArray<VulnerabilityLocation>,
  at: string
) => {
  const { fit } = context;
  const message = messageOf(result, rule);

  const title =
    fit.text(
      rule?.shortDescription?.text ?? rule?.name ?? headingOf(message),
      LIMIT.title,
      `${at}: its rule's title`
    ) ??
    fit.text(ruleId, LIMIT.title, `${at}: its rule id, as a title`) ??
    "Result";

  const attackScenario =
    fit.text(
      rule?.fullDescription?.text ?? rule?.fullDescription?.markdown,
      LIMIT.text,
      `${at}: its rule's description`
    ) ?? `${context.tool} reported ${ruleId} here; its report states no attack scenario.`;

  const help = fit.text(
    rule?.help?.text ?? rule?.help?.markdown,
    LIMIT.text,
    `${at}: its rule's help`
  );

  return {
    title,
    severity: resultSeverity(result, rule),
    locations,
    description: fit.text(message, LIMIT.text, `${at}: its message`) ?? title,
    attackScenario,
    suggestedFix: help === attackScenario ? null : help,
    evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
    cwe: cweOf(result, rule),
  };
};

const decodeDraft = Schema.decodeUnknownEffect(VulnerabilityDraft);

/** One failing result as a record; null when it isn't one (another kind, no location). */
const recordOf = (context: RunContext, result: Result, n: number, label: string) =>
  Effect.gen(function* () {
    const at = `result ${n + 1} of ${context.tool}`;
    const rule = ruleOf(context, result);

    const ruleId =
      context.fit.text(
        result.ruleId ?? result.rule?.id ?? rule?.id,
        LIMIT.line,
        `${at}: its rule id`
      ) ?? "unknown";

    const locations = locationsOf(context, result, at);
    const [first] = locations;

    if (first === undefined) return null;
    const fields = draftOf(context, result, rule, ruleId, locations, at);
    const snippet = snippetOf(result);
    const fallback = [JSON.stringify(first), snippet ?? "", messageOf(result, rule) ?? ""];
    const given = fingerprintsFrom(context, result, ruleId, fallback, at);
    const suppression = suppressionOf(result, context.fit, at);
    const over = context.fit.refusal(label);

    if (over !== null) return yield* over;

    const draft = yield* decodeDraft(fields).pipe(
      Effect.mapError(() =>
        importRefused(
          `Result ${n + 1} of ${context.tool} (${ruleId}) can't be recorded as a Vulnerability`,
          "Check the report is SARIF 2.1.0 as the tool wrote it."
        )
      )
    );

    const byCode =
      snippet === null ? [] : fingerprintsOf(draft, snippet).filter((f) => f.includes(":c:"));

    return { draft, fingerprints: [...given, ...byCode], suppression } satisfies ImportedRecord;
  });

/** What the runs checked clean (artifacts without results) and what they could not check. */
const coverageOf = (
  contexts: ReadonlyArray<RunContext>,
  flagged: ReadonlySet<string>,
  fit: Fit
) => {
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

  return new SweepCoverage({
    clean: fit.entries(clean, "the coverage's files checked clean"),
    notChecked: fit.entries(notChecked, "the coverage's parts not checked"),
  });
};

const toolOf = (run: Run, fit: Fit) =>
  fit.text(run.tool.driver.name, IMPORT_LIMITS.source, "the tool's name") ?? "SARIF";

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

    const fit = new Fit();

    const contexts = log.runs.map((run): RunContext => {
      const tool = toolOf(run, fit);

      return { run, tool, root: input.root, codex: tool === CODEX_TOOL, fit };
    });

    const total = log.runs.reduce((n, run) => n + (run.results?.length ?? 0), 0);

    if (total > IMPORT_LIMITS.results)
      return yield* importRefused(
        `${input.label} holds ${total} results; an import takes at most ${IMPORT_LIMITS.results}`,
        "Split the scan, or filter it to security results first."
      );

    const records: Array<ImportedRecord> = [];
    const absent: Array<ImportedRecord> = [];
    let skipped = 0;

    for (const context of contexts)
      for (const [n, result] of (context.run.results ?? []).entries()) {
        const record =
          (result.kind ?? fail) === fail ? yield* recordOf(context, result, n, input.label) : null;

        if (record === null) skipped += 1;
        else if (result.baselineState === "absent") absent.push(record);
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
    const tool = fit.text(tools.join(" + "), IMPORT_LIMITS.source, "the tools' names") ?? "SARIF";
    const source = IMPORT_LIMITS.source;
    const coverage = coverageOf(contexts, flagged, fit);

    const version = fit.text(
      driver?.semanticVersion ?? driver?.version,
      source,
      "the tool's version"
    );

    const kind = fit.text(category, source, "the run's category (automationDetails.id)");
    const scope = fit.text(`${tool} report ${input.label}`, LIMIT.line, "the scope") ?? tool;
    const over = fit.refusal(input.label);

    if (over !== null) return yield* over;

    return {
      source: new SweepSource({
        tool,
        version,
        category: kind,
        format: "sarif",
        digest: input.digest,
      }),
      scope,
      records,
      coverage,
      absent,
      complete: true,
      skipped,
    } satisfies ImportedReport;
  });
