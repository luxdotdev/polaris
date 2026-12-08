import {
  LessonScope,
  type Lesson,
  type LessonSearchResult,
  type LessonSummary,
  type SharedMemoryError,
} from "@polaris/protocol";
import { Match } from "effect";
import type { MemoryApprovalChange, MemoryMutationReceipt } from "../../sharedMemory/service.ts";
import { text } from "./session.ts";
import { rejection } from "./shared.ts";

const scope = (lesson: LessonSummary) =>
  LessonScope.match(lesson.scope, {
    Host: () => "Host",
    Workspace: ({ workspaceId }) => `Workspace (${workspaceId})`,
  });

const summary = (lesson: LessonSummary) => {
  const title = lesson.title.trim().replace(/\s+/gu, " ");

  return `${lesson.id} · revision ${lesson.revision} · ${scope(lesson)} · ${title}\nSource Turn: ${lesson.sourceTurn.sessionId} / ${lesson.sourceTurn.turnId}`;
};

const RECALL_CAP = 16_000;

const CUT = "\nMore text was left out. Narrow query or use recall with a lesson id.";

const bounded = (lines: ReadonlyArray<string>) => {
  const result = lines.join("\n");

  return text([
    result.length <= RECALL_CAP ? result : result.slice(0, RECALL_CAP - CUT.length) + CUT,
  ]);
};

export const recalledLesson = (lesson: Lesson) =>
  bounded(["Saved lesson:", summary(lesson), "", lesson.body]);

export const recalledLessons = ({ lessons, truncated }: LessonSearchResult) =>
  bounded([
    lessons.length === 0
      ? "No saved lessons matched."
      : `${lessons.length} saved ${lessons.length === 1 ? "lesson" : "lessons"}:`,
    ...lessons.map(summary),
    ...(truncated
      ? ["More matches were left out. Narrow query or use recall with a lesson id."]
      : []),
  ]);

export const mutationReceipt = (
  tool: "remember" | "forget",
  { id, revision }: MemoryMutationReceipt
) =>
  text([
    tool === "forget"
      ? `Forgot ${id} (revision ${revision}). Earlier turns are unchanged.`
      : `Saved ${id} (revision ${revision}).`,
  ]);

export const ineligible = () =>
  rejection(
    "E-MEMORY-INELIGIBLE",
    "Shared Memory is not available to this session now",
    "Use current instructions or ask the user to check this host's pilot setting and session privacy."
  );

/** Store and policy errors carry no saved content into a tool refusal. */
export const memoryRefusal = ({ reason }: SharedMemoryError) =>
  Match.value(reason).pipe(
    Match.when("not-found", () =>
      rejection(
        "E-MEMORY-NOT-FOUND",
        "That lesson is not available",
        "Search with recall for another lesson."
      )
    ),
    Match.when("conflict", () =>
      rejection(
        "E-MEMORY-STALE",
        "The change conflicts with current memory",
        "Review the current revision with recall. If the request already ended, ask the user before starting a new one."
      )
    ),
    Match.when("protected", () =>
      rejection(
        "E-MEMORY-PROTECTED",
        "That change is not available",
        "Ask the user to review Shared Memory in Settings."
      )
    ),
    Match.when("missing-source", () =>
      rejection(
        "E-MEMORY-NO-TURN",
        "The source turn is no longer active",
        "Start a new turn before changing a lesson."
      )
    ),
    Match.when("capacity", () =>
      rejection(
        "E-MEMORY-CAPACITY",
        "Shared memory has reached a pilot limit",
        "Leave the lesson unchanged. The user can still read or forget lessons in Settings."
      )
    ),
    Match.when("storage", () =>
      rejection(
        "E-MEMORY-STORAGE",
        "This host couldn't access Shared Memory",
        "Check the host and retry the same call."
      )
    ),
    Match.orElse(ineligible)
  );

const saved = ({ id, revision, scope, title, body }: Lesson) => ({
  id,
  revision,
  scope,
  title,
  body,
});

/** Private question text, never a tool result or push. JSON preserves exact content and boundaries. */
export const approvalQuestion = (change: MemoryApprovalChange) => {
  switch (change.kind) {
    case "create":
      return `Save this lesson across all workspaces on this host?\n\n${JSON.stringify(change.after, null, 2)}`;
    case "revise":
      return `Replace this saved lesson?\n\nSaved:\n${JSON.stringify(saved(change.before), null, 2)}\n\nReplacement:\n${JSON.stringify(change.after, null, 2)}`;
    case "forget":
      return `Remove this lesson from future recall and startup briefs?\n\n${JSON.stringify(saved(change.before), null, 2)}`;
  }
};
