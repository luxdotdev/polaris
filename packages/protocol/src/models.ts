/**
 * Models and reasoning effort (CONTEXT.md: Model). Both are named as the
 * Harness names them, so neither is a closed list: the Harness is the source
 * of truth, and each Model lists the effort levels it supports.
 */
import { Effect, Schema } from "effect";

/** A Model as its Harness names it (`gpt-5.5`, `claude-opus-5-5`, `anthropic/claude-sonnet-5-5`). */
export const ModelId = Schema.String;

export type ModelId = typeof ModelId.Type;

/** A reasoning effort level as the Harness names it (`low`, `high`, `xhigh`). */
export const ReasoningEffort = Schema.String;

export type ReasoningEffort = typeof ReasoningEffort.Type;

/**
 * A nullable field added after logs were written: absent decodes as null, so
 * events and snapshots from before it keep decoding.
 */
export const addedNullable = <S extends Schema.Top>(schema: S) =>
  Schema.NullOr(schema).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null)));

/**
 * `addedNullable` that constructors may also leave out, for a field most code
 * never sets (Review's additions to sessions and Turns).
 */
export const optionalNullable = <S extends Schema.Top>(schema: S) =>
  addedNullable(schema).pipe(Schema.withConstructorDefault(Effect.succeed(null)));

/** An array field added after logs were written: absent decodes as empty. */
export const addedArray = <S extends Schema.Top>(schema: S) =>
  Schema.Array(schema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([])));

/** `addedArray` that constructors may also leave out (empty). */
export const optionalArray = <S extends Schema.Top>(schema: S) =>
  addedArray(schema).pipe(Schema.withConstructorDefault(Effect.succeed([])));

/** Codex routing: null leaves the Harness default; default explicitly disables fast mode. */
export const ServiceTier = Schema.Literals(["default", "priority"]);

export type ServiceTier = typeof ServiceTier.Type;

/**
 * A gated access program (ENG-1084): Claude's Mythos gates a Model; Codex's Daybreak is a
 * session option (ADR 0147), so `daybreak` gates a Model only on a Daemon from before it.
 */
export const ModelGate = Schema.Literals(["daybreak", "mythos"]);

export type ModelGate = typeof ModelGate.Type;

/**
 * Whether a session on this Model can turn Daybreak on (ADR 0147), as the Harness's model
 * list reports it for this account: `enrollmentRequired` is the account's, `unavailable` the Model's.
 */
export const ModelDaybreak = Schema.Literals(["available", "enrollmentRequired", "unavailable"]);

export type ModelDaybreak = typeof ModelDaybreak.Type;

/** Daybreak on this Host's Codex account: granted when any Model's `daybreak` is available. */
export const DaybreakAccess = Schema.Literals(["granted", "notGranted", "unknown"]);

export type DaybreakAccess = typeof DaybreakAccess.Type;

/** The Cyber Verification Program: granted when the Claude account has Mythos. */
export const CvpAccess = Schema.Literals(["granted", "unknown"]);

export type CvpAccess = typeof CvpAccess.Type;

/**
 * A Harness account's gated access. Each field is answered by its own Harness
 * (`daybreak` by Codex, `cvp` by Claude); every other Harness reports unknown.
 */
export class ModelAccess extends Schema.Class<ModelAccess>("ModelAccess")({
  daybreak: DaybreakAccess,
  cvp: CvpAccess,
}) {}

export const unknownModelAccess = (): ModelAccess =>
  new ModelAccess({ daybreak: "unknown", cvp: "unknown" });

/** What a user reads when their account lacks a gated Model's program. */
export const MODEL_ACCESS_DENIED: Record<ModelGate, string> = {
  daybreak: "Daybreak access isn't granted for this ChatGPT account",
  mythos: "Mythos access isn't granted for this Claude account",
};

/** A session's or Turn's Daybreak (ADR 0147): absent, as in logs from before it, is off. */
export const addedDaybreak = Schema.Boolean.pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(false)),
  Schema.withConstructorDefault(Effect.succeed(false))
);

/** What a user reads when a session asks for Daybreak on a Model that doesn't take it. */
export const DAYBREAK_UNAVAILABLE_ON_MODEL =
  "Daybreak isn't available on this Model. Turn Daybreak off or choose another Model.";

/**
 * A gated Model, or Daybreak, the Harness account can't use: refused, never swapped for
 * another Model and never run without the program.
 */
export class ModelAccessDenied extends Schema.TaggedError<ModelAccessDenied>()(
  "ModelAccessDenied",
  {
    harness: Schema.String,
    model: ModelId,
    gate: ModelGate,
    /** `MODEL_ACCESS_DENIED[gate]`. */
    message: Schema.String,
  }
) {}

export const modelAccessDenied = (harness: string, model: ModelId, gate: ModelGate) =>
  new ModelAccessDenied({ harness, model, gate, message: MODEL_ACCESS_DENIED[gate] });

export class Model extends Schema.Class<Model>("Model")({
  id: ModelId,
  /** How the Harness displays it. */
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  /** The effort levels it supports, lowest first; empty when it takes none. */
  efforts: Schema.Array(ReasoningEffort),
  defaultEffort: Schema.NullOr(ReasoningEffort),
  /** The Model the Harness picks when none is given. */
  isDefault: Schema.Boolean,
  /** A security-focused Model (Mythos, recent Opus and Sonnet); false from older Daemons. */
  security: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
    Schema.withConstructorDefault(Effect.succeed(false))
  ),
  /** The access program it needs, null when it needs none; see `HarnessModels.access`. */
  gate: optionalNullable(ModelGate),
  /** Daybreak on this Model; absent or null when the Harness reports none (not Codex, an older Daemon). */
  daybreak: Schema.optionalKey(Schema.NullOr(ModelDaybreak)),
}) {}
