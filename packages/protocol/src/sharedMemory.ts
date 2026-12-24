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

/** Characters that show nothing or reorder what is shown: controls, invisible formatting and fillers, noncharacters. */
const HIDDEN =
  /(?![\t\n\r])[\p{Cc}\p{Cs}\p{Default_Ignorable_Code_Point}\p{Noncharacter_Code_Point}\uFFF9-\uFFFB]/u;

/** Scripts whose spelling uses joiners. */
const JOINING =
  "[\\u0600-\\u061B\\u061D-\\u109F\\u1780-\\u18AF\\u1950-\\u1CFF\\uA800-\\uABFF\\uFB50-\\uFDCF\\uFDF0-\\uFDFF\\uFE70-\\uFEFC\\u{10A00}-\\u{11FFF}\\u{1E900}-\\u{1E95F}]";

/** Scripts written without spaces, where a zero-width space may part words. */
const UNSPACED =
  "[\\u0E00-\\u0EFF\\u1000-\\u109F\\u1780-\\u17FF\\u1950-\\u19FF\\u1A20-\\u1AAF\\u1B00-\\u1B7F\\uA980-\\uA9FF\\uAA60-\\uAADF]";

/** Where real writing needs a hidden character: each match is kept. */
const WRITTEN = [
  // One joiner, or one word break, beside a letter of a script that uses it.
  `(?<=${JOINING})[\\u200C\\u200D]|(?<![\\u200B-\\u200D])[\\u200C\\u200D](?=${JOINING})`,
  `(?<=${UNSPACED})\\u200B|(?<![\\u200B-\\u200D])\\u200B(?=${UNSPACED})`,
  // Emoji: joined sequences, presentation selectors, keycaps, and the three subdivision flags.
  /(?<=\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)\u200D(?=\p{Extended_Pictographic})/u
    .source,
  /(?<=\p{Extended_Pictographic})[\uFE0E\uFE0F]|(?<=[0-9#*])\uFE0F(?=\u20E3)/u.source,
  /(?<=\u{1F3F4})\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}/u
    .source,
  // Mongolian selectors, a combining joiner before a mark, and Hangul jamo fillers.
  /(?<=[\u1820-\u18AA])[\u180B-\u180F]|(?<=[\u1820-\u18AA][\u180B-\u180D\u180F])\u180E/u.source,
  /(?<=[\p{L}\p{M}])(?<!\u034F)\u034F(?=(?!\u034F)\p{M})/u.source,
  /(?<=[\u1100-\u115E\uA960-\uA97C])\u1160|\u115F(?=[\u1161-\u11A7\uD7B0-\uD7C6])|\u115F\u1160(?=[\u11A8-\u11FF\uD7CB-\uD7FB])/u
    .source,
].join("|");

/** A glyph variant of the character before it: Han, CJK punctuation, mathematics, and a few scripts. */
const VARIANT =
  /(?<=\p{Script=Han})[\uFE00-\uFE02\u{E0100}-\u{E01EF}]|(?<=[\u1000-\u109F\u2200-\u22FF\u2A00-\u2AFF\u3001\u3002\uA840-\uA87F\uAA60-\uAA7F\uFF01-\uFF1F\u{10AC0}-\u{10AFF}\u{13000}-\u{1342F}])[\uFE00-\uFE06]/u;

const HIDDEN_OR_WRITTEN = new RegExp(`(${WRITTEN})|(${VARIANT.source})|${HIDDEN.source}`, "gu");

/** Enough for real names; more could spell out a hidden message, a byte at a time. */
const MAX_VARIANTS = 32;

const withoutHidden = (value: string) => {
  let variants = 0;

  return value.replace(HIDDEN_OR_WRITTEN, (_, written?: string, variant?: string) => {
    if (variant !== undefined) return variants++ < MAX_VARIANTS ? variant : "";

    return written ?? "";
  });
};

/**
 * `value` as a reader sees it: without hidden or direction-changing characters, except where a
 * script or an emoji is written with them. Text it leaves unchanged is safe to save.
 */
export const visibleText = (value: string): string => {
  const visible = withoutHidden(value);

  // Removing one character can leave another without the neighbour that justified it.
  return visible === value ? value : visibleText(visible);
};

const isVisible = Schema.makeFilter((value: string) => visibleText(value) === value, {
  expected:
    "without hidden or direction-changing characters (such as zero-width spaces, bidirectional controls or tag characters), which a person reviewing the lesson could not see",
});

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
  title: text(SHARED_MEMORY_LIMITS.title).check(isVisible).annotate({
    description: "Lesson title, at most 120 characters.",
  }),
  body: text(SHARED_MEMORY_LIMITS.body).check(isVisible).annotate({
    description:
      "The durable lesson in Markdown, at most 2,000 characters. Omit secrets and transcript excerpts.",
  }),
});

export type LessonContent = typeof LessonContent.Type;

export const LessonSummary = Schema.Struct({
  id: LessonId,
  revision: LessonRevision,
  scope: LessonScope,
  // Not `LessonContent`'s check: a lesson saved before it must still load.
  title: text(SHARED_MEMORY_LIMITS.title),
  sourceTurn: LessonSourceTurn,
  createdAt: Timestamp,
  updatedAt: Timestamp,
  updatedBy: LessonAuthor,
  protection: LessonProtection,
});

export type LessonSummary = typeof LessonSummary.Type;

export const Lesson = Schema.Struct({
  ...LessonSummary.fields,
  body: text(SHARED_MEMORY_LIMITS.body),
});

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
