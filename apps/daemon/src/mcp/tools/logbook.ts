/** `logbook_read` and `logbook_note`: a Task's Logbook through L1's service and its access rules. */
import {
  ConstellationCommand,
  type ConstellationRejected,
  type ConstellationResult,
  type LogbookPage,
  Sequence,
  TaskId,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { logbookLine } from "../../constellation/delivery/logbook.ts";
import { type McpBinding, sessionBinding } from "../binding.ts";
import { inputDecodeOptions } from "../inputIssues.ts";
import {
  type BoundTool,
  type ConstellationCommands,
  errorResult,
  inputRejection,
  jsonSchema,
  type McpToolResult,
  READ_ONLY,
  type toolFactory,
  withoutGraph,
} from "./shared.ts";

const C = ConstellationCommand.cases;

const NoteText = C.Note.fields.text.annotate({
  description: "The note: a decision, finding or dead end the next Attempt should know.",
});

const pageText = (page: LogbookPage) =>
  [
    `Logbook · ${page.taskId ?? "every Task"} · cursor ${page.cursor}`,
    "Attempts:",
    ...(page.attempts.length === 0
      ? ["None yet."]
      : page.attempts.map(
          (a) =>
            `${a.taskId} Attempt ${a.number} (${a.attemptId}) · ${a.cause} · ${a.state} · from #${a.sequence}`
        )),
    `Entries (${page.entries.length}):`,
    ...(page.entries.length === 0 ? ["None after since."] : page.entries.map(logbookLine)),
    `Next: pass since: ${page.cursor} to read only what follows.`,
  ].join("\n");

/** A read is not a command, and its refusal carries no graph: that would show what it may not read. */
const readTool = (
  binding: McpBinding,
  commands: ConstellationCommands,
  description: string
): BoundTool => {
  const schema = Schema.Struct({
    task: Schema.optionalKey(
      TaskId.annotate({
        description: "A short Task id such as A1; default every Task's (Lead only).",
      })
    ),
    since: Schema.optionalKey(
      Sequence.annotate({ description: "The cursor the last read returned; only later entries." })
    ),
  });

  return {
    name: "logbook_read",
    description,
    inputSchema: jsonSchema(schema),
    annotations: READ_ONLY,
    call: (input) =>
      Effect.runPromise(
        Schema.decodeUnknownEffect(schema)(input, inputDecodeOptions).pipe(
          Effect.mapError((error) => inputRejection("logbook_read", error, input)),
          Effect.flatMap((scope) =>
            commands.logbook.read(sessionBinding(binding), {
              constellationId: binding.constellationId,
              taskId: scope.task,
              since: scope.since,
            })
          ),
          Effect.map((page): McpToolResult => ({
            content: [{ type: "text", text: pageText(page) }],
          })),
          Effect.catchTag("ConstellationRejected", (error) =>
            Effect.succeed(errorResult(withoutGraph(error)))
          )
        )
      ),
  };
};

type Submit = (
  command: ConstellationCommand
) => Effect.Effect<ConstellationResult, ConstellationRejected>;

const NOTED = {
  mutates: true,
  graphFree: true,
  summary: "Note recorded on the Logbook.",
  next: "A note is a record only and reaches no worker; use message to steer one.",
} as const;

/** A worker reads its own Task's Logbook and those of the Tasks it depends on, and notes its own. */
export const workerLogbookTools = (
  binding: McpBinding,
  commands: ConstellationCommands,
  define: ReturnType<typeof toolFactory>,
  submit: Submit,
  ownTask: Effect.Effect<TaskId, ConstellationRejected>
): ReadonlyArray<BoundTool> => [
  readTool(
    binding,
    commands,
    "Read a Task's Logbook: its Attempts, questions and answers, messages, Claims, reviews and notes. task is your own Task or one it depends on; since is a cursor from an earlier read, to get only what came after."
  ),
  define(
    "logbook_note",
    "Write a note on your own Task's Logbook: a decision, a finding or a dead end the next Attempt and the workers of dependent Tasks should know. A note is a record only; the Lead is not woken by it.",
    Schema.Struct({ text: NoteText }),
    (input) =>
      Effect.flatMap(ownTask, (taskId) =>
        submit(C.Note.make({ constellationId: binding.constellationId, taskId, text: input.text }))
      ),
    NOTED
  ),
];

/** The Lead reads any Task's Logbook, or every Task's without task, and notes on any Task. */
export const leadLogbookTools = (
  binding: McpBinding,
  commands: ConstellationCommands,
  define: ReturnType<typeof toolFactory>,
  submit: Submit
): ReadonlyArray<BoundTool> => [
  readTool(
    binding,
    commands,
    "Read a Task's Logbook (its Attempts, questions and answers, messages, Claims, reviews and notes), or every Task's without task. since is a cursor from an earlier read, to get only what came after."
  ),
  define(
    "logbook_note",
    "Write a note on a Task's Logbook: a decision or context its next Attempt and the workers of dependent Tasks should read. A note is a record only; use message to steer a worker.",
    Schema.Struct({
      task: TaskId.annotate({ description: "The short Task id the note lands on, such as A1." }),
      text: NoteText,
    }),
    (input) =>
      submit(
        C.Note.make({
          constellationId: binding.constellationId,
          taskId: input.task,
          text: input.text,
        })
      ),
    NOTED
  ),
];
