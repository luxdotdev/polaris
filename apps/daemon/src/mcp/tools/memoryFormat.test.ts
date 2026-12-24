import { expect, test } from "bun:test";
import {
  Lesson,
  LessonAuthor,
  LessonId,
  LessonRevision,
  LessonScope,
  SessionId,
  SHARED_MEMORY_LIMITS,
  SHARED_MEMORY_OUTCOME_META,
  SharedMemoryError,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import { Schema } from "effect";
import { toolItem } from "../../harness/claude/translate.ts";
import { toTurnItem } from "../../harness/codex/mapping.ts";
import { ThreadItem } from "../../harness/codex/protocol.ts";
import { memoryRefusal, recalledLesson, recalledLessons } from "./memoryFormat.ts";

const bodyStart = "  Keep the checklist next to the release notes.\n\n";

const bodyEnd = "\n  Confirm the checksum.\n";

const body =
  bodyStart + "x".repeat(SHARED_MEMORY_LIMITS.body - bodyStart.length - bodyEnd.length) + bodyEnd;

const workspaceLesson = Lesson.make({
  id: LessonId.make("L-7"),
  revision: LessonRevision.make(3),
  scope: LessonScope.cases.Workspace.make({ workspaceId: WorkspaceId.make("ws-relay") }),
  title: "Handoff checklist",
  body,
  sourceTurn: { sessionId: SessionId.make("source-session"), turnId: TurnId.make("source-turn") },
  createdAt: "2026-12-06T12:00:00Z",
  updatedAt: "2026-12-07T12:00:00Z",
  updatedBy: LessonAuthor.cases.User.make({}),
  protection: "user-protected",
});

test("recall search labels the saved scope of each summary without including bodies", () => {
  const hostLesson = Lesson.make({
    ...workspaceLesson,
    id: LessonId.make("L-8"),
    scope: LessonScope.cases.Host.make({}),
    title: "Host checklist",
    body: "Include a note about skipped checks.",
  });

  const result = recalledLessons({ lessons: [workspaceLesson, hostLesson], truncated: true });
  const text = result.content[0]?.text;

  expect(text).toContain("L-7 · revision 3 · Workspace (ws-relay) · Handoff checklist\n");
  expect(text).toContain("L-8 · revision 3 · Host · Host checklist\n");
  expect(text).not.toContain("Keep the checklist next to the release notes.");
  expect(text).not.toContain(hostLesson.body);
  expect(text).toContain("More matches were left out.");
  expect(result._meta).toEqual({ [SHARED_MEMORY_OUTCOME_META]: { operation: "recall", count: 2 } });
});

test("the search count excludes summaries that do not fit in the result", () => {
  const large = Lesson.make({
    ...workspaceLesson,
    id: LessonId.make("L-9"),
    sourceTurn: { ...workspaceLesson.sourceTurn, turnId: TurnId.make("synthetic".repeat(2_000)) },
  });

  const result = recalledLessons({ lessons: [workspaceLesson, large], truncated: false });
  const content = result.content[0]?.text;

  expect(content).toStartWith("2 saved lessons:\nL-7");
  expect(content).toContain("L-9 · revision 3");
  expect(content).toHaveLength(16_000);
  expect(content).toEndWith("More text was left out. Narrow query or use recall with a lesson id.");
  expect(result._meta[SHARED_MEMORY_OUTCOME_META]).toEqual({ operation: "recall", count: 1 });
});

test("both Claude Code and Codex adapters preserve count-only metadata beside the original tool result", () => {
  const result = recalledLesson(workspaceLesson);
  const input = { id: workspaceLesson.id };

  const claude = toolItem({
    id: "synthetic-claude",
    name: "mcp__polaris__recall",
    input,
    cwd: "/fixture",
    status: "completed",
    resultText: result.content[0]?.text ?? null,
    structured: result,
  });

  const codex = toTurnItem(
    Schema.decodeUnknownSync(ThreadItem)({
      type: "mcpToolCall",
      id: "synthetic-codex",
      server: "polaris",
      tool: "recall",
      status: "completed",
      arguments: input,
      result: { ...result, structuredContent: null },
      error: null,
    })
  );

  for (const item of [claude, codex])
    expect(item).toMatchObject({
      mcp: { server: "polaris", tool: "recall" },
      status: "completed",
      output: {
        content: result.content,
        _meta: { [SHARED_MEMORY_OUTCOME_META]: { operation: "recall", count: 1 } },
      },
    });
});

test("recall by ID reports the same scope and returns the full saved body verbatim", () => {
  const result = recalledLesson(workspaceLesson);
  const text = result.content[0]?.text;

  expect(text).toContain("L-7 · revision 3 · Workspace (ws-relay) · Handoff checklist\n");
  expect(text?.split("\n\n").slice(1).join("\n\n")).toBe(body);
});

test("a capacity refusal exposes no storage details and points to owner forget", () => {
  const result = memoryRefusal(
    new SharedMemoryError({
      reason: "capacity",
      message: "private details",
      fix: "private details",
    })
  );

  expect(result.findings).toMatchObject([
    { code: "E-MEMORY-CAPACITY", message: "Shared memory has reached a pilot limit" },
  ]);
  expect(result.findings[0]?.fix).toContain("read, edit or forget lessons in Settings");
  expect(JSON.stringify(result)).not.toContain("private details");
});

test("recall displays a multiline title on one line before the Source Turn", () => {
  const lesson = Lesson.make({ ...workspaceLesson, title: "Handoff\r\n  checklist\u2028notes" });

  const summaryLines = [
    "L-7 · revision 3 · Workspace (ws-relay) · Handoff checklist notes",
    "Source Turn: source-session / source-turn",
  ];

  const search = recalledLessons({ lessons: [lesson], truncated: false });
  const read = recalledLesson(lesson);

  expect(search.content[0]?.text?.split("\n")).toEqual(["1 saved lesson:", ...summaryLines]);
  expect(read.content[0]?.text?.split("\n").slice(0, 4)).toEqual([
    "Saved lesson:",
    ...summaryLines,
    "",
  ]);
});
