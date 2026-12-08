import { Schema } from "effect";
import { RequestId, SessionId, Timestamp, TurnId, WorkspaceId } from "./ids.ts";
import { setting } from "./settings.ts";

export const SHARED_MEMORY_CAPABILITY = "shared-memory";

export const SHARED_MEMORY_ENABLED_KEY = "sharedMemory.enabled";

export const SharedMemoryEnabled = setting(Schema.Boolean, {
  description:
    "Experimental: let eligible private agent sessions on this host share lessons. Off by default.",
  default: false,
  userOnly: true,
});

export const SHARED_MEMORY_LIMITS = {
  title: 120,
  body: 2_000,
  query: 256,
  defaultResults: 10,
  results: 20,
  brief: 4_000,
} as const;

const text = (max: number) => Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(max));

export const LessonId = Schema.String.check(Schema.isPattern(/^L-[1-9]\d{0,15}$/u)).pipe(
  Schema.brand("LessonId")
);

export type LessonId = typeof LessonId.Type;

/** A lesson starts at revision 1; each edit and forget advances it. */
export const LessonRevision = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)
).pipe(Schema.brand("LessonRevision"));

export type LessonRevision = typeof LessonRevision.Type;

export const LessonScope = Schema.TaggedUnion({
  Host: {},
  Workspace: { workspaceId: WorkspaceId },
});

export type LessonScope = typeof LessonScope.Type;

export const LessonSourceTurn = Schema.Struct({ sessionId: SessionId, turnId: TurnId });

export type LessonSourceTurn = typeof LessonSourceTurn.Type;

/** Display provenance, never an input or an authority. The source is the original Turn. */
export const LessonAuthor = Schema.TaggedUnion({ User: {}, Agent: { sessionId: SessionId } });

export type LessonAuthor = typeof LessonAuthor.Type;

export const LessonProtection = Schema.Literals(["ordinary", "user-protected"]);

export type LessonProtection = typeof LessonProtection.Type;

export const LessonContent = Schema.Struct({
  title: text(SHARED_MEMORY_LIMITS.title).annotate({
    description: "Lesson title, at most 120 characters.",
  }),
  body: text(SHARED_MEMORY_LIMITS.body).annotate({
    description:
      "The durable lesson in Markdown, at most 2,000 characters. Omit secrets and transcript excerpts.",
  }),
});

export type LessonContent = typeof LessonContent.Type;

export const LessonSummary = Schema.Struct({
  id: LessonId,
  revision: LessonRevision,
  scope: LessonScope,
  title: LessonContent.fields.title,
  sourceTurn: LessonSourceTurn,
  createdAt: Timestamp,
  updatedAt: Timestamp,
  updatedBy: LessonAuthor,
  protection: LessonProtection,
});

export type LessonSummary = typeof LessonSummary.Type;

export const Lesson = Schema.Struct({ ...LessonSummary.fields, body: LessonContent.fields.body });

export type Lesson = typeof Lesson.Type;

export const LessonRef = Schema.Struct({
  id: LessonId.annotate({ description: "Lesson ID returned by recall." }),
  expectedRevision: LessonRevision.annotate({
    description: "Revision you reviewed, returned by recall.",
  }),
});

export type LessonRef = typeof LessonRef.Type;

export const LessonIdInput = Schema.Struct({ id: LessonRef.fields.id });

export type LessonIdInput = typeof LessonIdInput.Type;

export const LessonRequestId = Schema.optionalKey(
  RequestId.check(Schema.isMinLength(1), Schema.isMaxLength(200))
).annotate({ description: "Reuse for an identical retry; at most 200 characters." });

export const ReviseLessonInput = Schema.Struct({
  ...LessonRef.fields,
  ...LessonContent.fields,
  requestId: LessonRequestId,
});

export type ReviseLessonInput = typeof ReviseLessonInput.Type;

export const ForgetLessonInput = Schema.Struct({ ...LessonRef.fields, requestId: LessonRequestId });

export type ForgetLessonInput = typeof ForgetLessonInput.Type;

export const LessonSearchInput = Schema.Struct({
  query: Schema.optionalKey(text(SHARED_MEMORY_LIMITS.query)).annotate({
    description: "Search words, at most 256 characters. Omit to list recently updated lessons.",
  }),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: SHARED_MEMORY_LIMITS.results }))
  ).annotate({
    description: "Maximum results, 1–20; defaults to 10.",
  }),
});

export type LessonSearchInput = typeof LessonSearchInput.Type;

export const LessonSearchResult = Schema.Struct({
  lessons: Schema.Array(LessonSummary).check(Schema.isMaxLength(SHARED_MEMORY_LIMITS.results)),
  truncated: Schema.Boolean,
});

export type LessonSearchResult = typeof LessonSearchResult.Type;

export const SharedMemoryView = Schema.Struct({
  /** Null selects Host-wide lessons only; a Workspace also sees Host-wide lessons. */
  workspaceId: Schema.NullOr(WorkspaceId),
});

export type SharedMemoryView = typeof SharedMemoryView.Type;

/** The exact generated Markdown for startup and Settings; empty when no lesson is selected. */
export const SharedMemoryBrief = Schema.Struct({
  markdown: Schema.String.check(Schema.isMaxLength(SHARED_MEMORY_LIMITS.brief)),
});

export type SharedMemoryBrief = typeof SharedMemoryBrief.Type;

/** Mutation receipt, not a readable lesson or a restore operation. No forgotten text is retained here. */
export const ForgottenLesson = Schema.Struct({ id: LessonId, revision: LessonRevision });

export type ForgottenLesson = typeof ForgottenLesson.Type;

export class SharedMemoryError extends Schema.TaggedError<SharedMemoryError>()(
  "SharedMemoryError",
  {
    reason: Schema.Literals([
      "disabled",
      "ineligible",
      "missing-source",
      "not-found",
      "conflict",
      "protected",
      "capacity",
      "storage",
    ]),
    message: Schema.String,
    fix: Schema.String,
  }
) {}
