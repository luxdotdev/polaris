import {
  ForgetLessonInput,
  LessonContent,
  LessonRef,
  LessonRequestId,
  LessonSearchInput,
} from "@polaris/protocol";
import { Schema } from "effect";

const RecallInput = Schema.Struct({
  id: Schema.optionalKey(LessonRef.fields.id).annotate({
    description: "Open one lesson by ID; omit query and limit.",
  }),
  ...LessonSearchInput.fields,
}).check(
  Schema.makeFilter(
    ({ id, query, limit }) =>
      id === undefined ||
      (query === undefined && limit === undefined) ||
      "Give id alone, or search with query and limit."
  )
);

const RememberInput = Schema.Struct({
  ...LessonContent.fields,
  id: Schema.optionalKey(LessonRef.fields.id).annotate({
    description: "Revise this lesson; omit to create a new one.",
  }),
  expectedRevision: Schema.optionalKey(LessonRef.fields.expectedRevision).annotate({
    description: "Required with id; pass the revision you reviewed.",
  }),
  scope: Schema.optionalKey(Schema.Literals(["workspace", "host"])).annotate({
    description:
      "New lessons only. Defaults to this workspace. Host-wide creation needs approval of the exact lesson.",
  }),
  requestId: LessonRequestId,
}).check(
  Schema.makeFilter(
    ({ id, expectedRevision, scope }) =>
      (id === undefined && expectedRevision === undefined) ||
      (id !== undefined && expectedRevision !== undefined && scope === undefined) ||
      "To revise, give id and expectedRevision together and omit scope."
  )
);

export const memoryCatalog = {
  recall: {
    name: "recall",
    description:
      "Find saved lessons on this host and in this workspace, or open one by id. Returns revisions and source turns. Returning a lesson keeps this session and forks that inherit its context private. Current instructions take precedence.",
    input: RecallInput,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  remember: {
    name: "remember",
    description:
      "Save a durable correction, preference, decision or verified discovery from this turn. To revise, use the lesson's id and the revision you reviewed. Creating or revising a Host lesson, or revising a user-protected Workspace lesson, waits up to 50 seconds for owner approval of the exact change. Revising a lesson keeps this session private, as recall does. Reuse requestId on a retry, within 24 hours.",
    input: RememberInput,
    annotations: { openWorldHint: false },
  },
  forget: {
    name: "forget",
    description:
      "Remove a lesson from future recall and startup briefs using the revision you reviewed. Removing a Host lesson or a user-protected Workspace lesson waits up to 50 seconds for owner approval of the exact change. This does not erase earlier turns, and keeps this session private, as recall does. Reuse requestId on a retry, within 24 hours.",
    input: ForgetLessonInput,
    annotations: { openWorldHint: false, destructiveHint: true },
  },
} as const;
