/**
 * Polaris permission modes and approval decisions, mapped onto Claude Code's.
 */
import type {
  CanUseTool,
  PermissionMode as ClaudePermissionMode,
  PermissionResult,
  PermissionUpdate,
} from "@anthropic-ai/claude-agent-sdk";
import {
  ApprovalDecision,
  type ApprovalKind,
  ApprovalQuestion,
  CommandNote,
  type PermissionMode,
  QuestionOption,
} from "@polaris/protocol";
import { Option, Predicate } from "effect";
import { type CommandFields, commandNotes, flag, harmless, notedDetail } from "../commandNotes.ts";
import { decodeQuestions, present, type ToolPayload, toolFields } from "./payloads.ts";

/** A tool call's input as `canUseTool` receives it. */
export type ToolUseInput = Parameters<CanUseTool>[1];

/**
 * - plan → `plan`: Claude Code reads and plans, and asks before it edits or runs anything.
 * - supervised → `default`: prompt for anything not already allowed.
 * - auto-edits → `acceptEdits`: file edits in the working directories are auto-approved.
 * - auto → `auto`: Claude Code's own classifier approves or denies each prompt. It is the
 *   same idea as Polaris's "auto" (the Harness decides, the user is asked only when it can't).
 * - full-access → `bypassPermissions`: nothing prompts.
 */
export const toClaudePermissionMode = (mode: PermissionMode): ClaudePermissionMode => {
  switch (mode) {
    case "plan":
      return "plan";
    case "supervised":
      return "default";
    case "auto-edits":
      return "acceptEdits";
    case "auto":
      return "auto";
    case "full-access":
      return "bypassPermissions";
  }
};

const FILE_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

export const isQuestionTool = (toolName: string): boolean => toolName === "AskUserQuestion";

export const approvalKind = (toolName: string): ApprovalKind => {
  if (toolName === "Bash") return "command";

  if (FILE_TOOLS.has(toolName)) return "file-change";

  if (isQuestionTool(toolName)) return "question";

  return "tool";
};

/** The questions of an `AskUserQuestion` call (1–4, each with 2–4 options). */
export const parseQuestions = (input: ToolPayload): ReadonlyArray<ApprovalQuestion> =>
  Option.match(decodeQuestions(input), {
    onNone: () => [],
    onSome: ({ questions }) =>
      present(questions).map(
        (q) =>
          new ApprovalQuestion({
            question: q.question,
            header: q.header ?? "",
            options: present(q.options).map(
              (o) => new QuestionOption({ label: o.label, description: o.description ?? null })
            ),
            multiSelect: q.multiSelect === true,
          })
      ),
  });

/** A one-line summary of a tool call, for approval cards and notifications. */
export interface ToolDescription {
  readonly title: string;
  readonly detail: string | null;
  readonly commandText?: string | undefined;
  /** For a tool or a command: its text is all of the request, so it may be answered from that alone. */
  readonly textWhole?: boolean | undefined;
}

const holdsOnly = (input: ToolPayload, fields: ReadonlyArray<string>) =>
  Predicate.isObject(input) && Object.keys(input).every((key) => fields.includes(key));

/** Bash's own fields: the description is in the title, and a timeout only ends the command. */
const BASH_FIELDS: CommandFields = new Map([
  ["dangerouslyDisableSandbox", flag(CommandNote.sandboxOff)],
  ["run_in_background", flag(CommandNote.background)],
  ["command", harmless],
  ["description", harmless],
  ["timeout", harmless],
]);

export const describeToolCall = (toolName: string, input: ToolPayload): ToolDescription => {
  const i = toolFields(input);

  switch (toolName) {
    case "Bash":
      return {
        title: i.description ?? "Run a command",
        ...notedDetail(commandNotes(input, BASH_FIELDS), i.command),
        commandText: i.command ?? undefined,
      };
    case "Edit":
    case "MultiEdit":
      return { title: "Edit a file", detail: i.file_path };
    case "Write":
      return { title: "Write a file", detail: i.file_path };
    case "NotebookEdit":
      return { title: "Edit a notebook", detail: i.notebook_path };
    case "WebFetch":
      return {
        title: "Fetch a web page",
        detail: present([i.url, i.prompt]).join("\n") || null,
        // A line break in the address would read as the prompt.
        textWhole:
          i.url !== null &&
          !/\s/.test(i.url) &&
          i.prompt !== null &&
          holdsOnly(input, ["url", "prompt"]),
      };
    case "WebSearch":
      return {
        title: "Search the web",
        detail: i.query,
        textWhole: i.query !== null && holdsOnly(input, ["query"]),
      };
    case "ExitPlanMode":
      return { title: "Approve the plan", detail: i.plan };
    case "AskUserQuestion": {
      const questions = parseQuestions(input);

      return {
        title: questions[0]?.question ?? "Claude has a question",
        detail: questions.length > 1 ? questions.map((q) => q.question).join("\n") : null,
      };
    }

    default:
      return { title: `Use ${toolName}`, detail: JSON.stringify(input), textWhole: true };
  }
};

interface PromptWords {
  readonly title?: string | undefined;
  readonly description?: string | undefined;
}

/** What an Approval says of a tool call. Claude Code's own title may not name the tool, so the detail then does. */
export const askedToolCall = (
  toolName: string,
  input: ToolPayload,
  words: PromptWords
): ToolDescription => {
  const described = describeToolCall(toolName, input);
  const title = isQuestionTool(toolName) ? described.title : (words.title ?? described.title);
  const detail = described.detail ?? words.description ?? null;

  const reworded =
    approvalKind(toolName) === "tool" && described.textWhole === true && title !== described.title;

  return { ...described, title, detail: reworded ? `${described.title}\n${detail}` : detail };
};

/**
 * The `answers` map `AskUserQuestion` expects (question text → answer; several labels joined
 * with ", "). Without per-question answers, several questions take one line each when the
 * line count matches, else every question takes the whole text.
 */
export const answersFor = (
  questions: ReadonlyArray<ApprovalQuestion>,
  answer: { readonly text: string; readonly answers?: ReadonlyArray<ReadonlyArray<string>> }
): Record<string, string> => {
  const { text, answers } = answer;
  const lines = text.split("\n").map((l) => l.trim());
  const perLine = questions.length > 1 && lines.length === questions.length;

  const forQuestion = (i: number): string => {
    const chosen = answers?.[i];

    if (chosen !== undefined && chosen.length > 0) return chosen.join(", ");

    return perLine ? lines[i]! : text;
  };

  return Object.fromEntries(questions.map((q, i) => [q.question, forQuestion(i)]));
};

/** Whether a decision lets Claude out of plan mode: allowing its ExitPlanMode call does. */
export const leavesPlan = (toolName: string, decision: ApprovalDecision): boolean =>
  toolName === "ExitPlanMode" && ApprovalDecision.guards.Allow(decision);

export const DEFAULT_DENY_MESSAGE = "The user declined this action.";

/** Turn a Client's decision into the SDK's `canUseTool` answer. */
export const toPermissionResult = (
  decision: ApprovalDecision,
  request: {
    readonly toolName: string;
    readonly input: ToolUseInput;
    readonly suggestions: ReadonlyArray<PermissionUpdate>;
  }
): PermissionResult =>
  ApprovalDecision.match(decision, {
    Allow: (allow): PermissionResult =>
      allow.remember && request.suggestions.length > 0
        ? {
            behavior: "allow",
            updatedInput: request.input,
            updatedPermissions: [...request.suggestions],
          }
        : { behavior: "allow", updatedInput: request.input },
    Deny: (deny): PermissionResult => ({
      behavior: "deny",
      message: deny.reason ?? DEFAULT_DENY_MESSAGE,
    }),
    // Only Secret Requests take Provided, and no Harness asks one: decline.
    Provided: (): PermissionResult => ({ behavior: "deny", message: DEFAULT_DENY_MESSAGE }),
    Answer: (answer): PermissionResult =>
      isQuestionTool(request.toolName)
        ? {
            behavior: "allow",
            updatedInput: {
              ...request.input,
              answers: answersFor(parseQuestions(request.input), answer),
            },
          }
        : // A typed reply to a permission prompt: decline, and hand Claude the user's words.
          { behavior: "deny", message: answer.text },
  });
