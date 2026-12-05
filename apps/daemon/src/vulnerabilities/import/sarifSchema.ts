/**
 * The part of SARIF 2.1.0 the importer reads, leniently: every field optional, unknown ones
 * ignored, so any emitter's report (Semgrep, CodeQL, Codex Security) decodes.
 */
import { Effect, Schema } from "effect";

const Str = Schema.optionalKey(Schema.String);

const Int = Schema.optionalKey(Schema.Number);

/** A property bag's field: free-form in SARIF, so a value of another type is left out. */
const lenient = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(schema.pipe(Schema.catchDecoding(() => Effect.succeedNone)));

/** The property-bag fields scanners put Severity and CWE in (GitHub's, Semgrep's, Codex's). */
const PropertyBag = Schema.Struct({
  "security-severity": lenient(Schema.Union([Schema.Finite, Schema.FiniteFromString])),
  severity: lenient(Schema.String),
  cwe: lenient(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  tags: lenient(Schema.Array(Schema.String)),
});

export type PropertyBag = typeof PropertyBag.Type;

const Properties = Schema.optionalKey(PropertyBag);

const Message = Schema.Struct({
  text: Str,
  markdown: Str,
  id: Str,
  arguments: Schema.optionalKey(Schema.Array(Schema.String)),
});

const ArtifactLocation = Schema.Struct({ uri: Str, uriBaseId: Str, index: Int });

const Region = Schema.Struct({
  startLine: Int,
  endLine: Int,
  snippet: Schema.optionalKey(Schema.Struct({ text: Str })),
});

export const PhysicalLocation = Schema.Struct({
  artifactLocation: Schema.optionalKey(ArtifactLocation),
  region: Schema.optionalKey(Region),
});

const Location = Schema.Struct({ physicalLocation: Schema.optionalKey(PhysicalLocation) });

const MultiformatText = Schema.optionalKey(Schema.Struct({ text: Str, markdown: Str }));

export const Rule = Schema.Struct({
  id: Str,
  name: Str,
  shortDescription: MultiformatText,
  fullDescription: MultiformatText,
  help: MultiformatText,
  messageStrings: Schema.optionalKey(Schema.Record(Schema.String, Schema.Struct({ text: Str }))),
  defaultConfiguration: Schema.optionalKey(Schema.Struct({ level: Str })),
  properties: Properties,
});

export type Rule = typeof Rule.Type;

const ToolComponent = Schema.Struct({
  name: Str,
  semanticVersion: Str,
  version: Str,
  rules: Schema.optionalKey(Schema.Array(Rule)),
});

export type ToolComponent = typeof ToolComponent.Type;

const Suppression = Schema.Struct({ kind: Str, status: Str, justification: Str });

const Fingerprints = Schema.optionalKey(Schema.Record(Schema.String, Schema.String));

export const Result = Schema.Struct({
  ruleId: Str,
  ruleIndex: Int,
  rule: Schema.optionalKey(
    Schema.Struct({
      id: Str,
      index: Int,
      toolComponent: Schema.optionalKey(Schema.Struct({ index: Int, name: Str })),
    })
  ),
  kind: Str,
  level: Str,
  message: Schema.optionalKey(Message),
  locations: Schema.optionalKey(Schema.Array(Location)),
  partialFingerprints: Fingerprints,
  fingerprints: Fingerprints,
  baselineState: Str,
  suppressions: Schema.optionalKey(Schema.Array(Suppression)),
  properties: Properties,
});

export type Result = typeof Result.Type;

const Notification = Schema.Struct({
  level: Str,
  message: Schema.optionalKey(Message),
  locations: Schema.optionalKey(Schema.Array(Location)),
});

export const Run = Schema.Struct({
  tool: Schema.Struct({
    driver: ToolComponent,
    extensions: Schema.optionalKey(Schema.Array(ToolComponent)),
  }),
  results: Schema.optionalKey(Schema.Array(Result)),
  artifacts: Schema.optionalKey(
    Schema.Array(Schema.Struct({ location: Schema.optionalKey(ArtifactLocation) }))
  ),
  originalUriBaseIds: Schema.optionalKey(Schema.Record(Schema.String, Schema.Struct({ uri: Str }))),
  automationDetails: Schema.optionalKey(Schema.Struct({ id: Str })),
  invocations: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        executionSuccessful: Schema.optionalKey(Schema.Boolean),
        toolExecutionNotifications: Schema.optionalKey(Schema.Array(Notification)),
      })
    )
  ),
});

export type Run = typeof Run.Type;

export const SarifLog = Schema.Struct({
  version: Schema.Literal("2.1.0"),
  runs: Schema.Array(Run),
});

export type SarifLog = typeof SarifLog.Type;
