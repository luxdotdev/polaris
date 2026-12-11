import { AgentControlInput, AgentStartInput } from "../sessions/control.ts";
import {
  compactCommandTool,
  type CommandRejected,
  defineCommands,
  DaemonRpcs,
  type NotFound,
  type NotGranted,
  type SessionId,
} from "@polaris/protocol";
/** Every binding's history tools: `sessions`, `search_history`, `read_history` and `origins`. */
import { Effect, Match, Schema, Struct } from "effect";
import { ASK_PARENT_TO_START, SUBAGENT_CREATION_REFUSAL } from "../../subagents/admission.ts";
import type { StartRefusal } from "../sessions/placement.ts";
import { HistoryOutcome, sessionLine } from "../sessions/history.ts";
import type { SessionTools } from "../sessions/index.ts";
import { CallCommandId, idempotency, RequestId, type Idempotency } from "./idempotency.ts";
import { READ_ONLY, rejection, withRequestId, type BoundTool } from "./shared.ts";
import { sessionTool, text } from "./session.ts";
import { originsTool } from "./origins.ts";

const Scope = Schema.Literals(["session", "workspace", "host"]).annotate({
  description: "Where to search: session (default), workspace or host.",
});

const Limit = (maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum })).annotate({
    description: `How many to return: 1 to ${maximum}, default 20.`,
  });

const readFailed = rejection("E-READ", "The history couldn't be read", "Try again shortly.");

const answer = (caller: SessionId, next: string) => (outcome: HistoryOutcome) =>
  HistoryOutcome.$match(outcome, {
    Text: ({ text: body }) => Effect.succeed(text([body, `Next: ${next}`])),
    NoCaller: () =>
      Effect.fail(
        rejection("E-SESSION", "This session isn't on this Host", "Continue without history.")
      ),
    NotFound: ({ reference }) =>
      Effect.fail(
        rejection(
          "E-NOT-FOUND",
          `No session matches "${reference}"`,
          "Call sessions to find its id, or leave session out to use your own."
        )
      ),
    Withheld: ({ reference, review }) =>
      Effect.fail(
        rejection(
          "E-SWEEP-INDEPENDENT",
          `"${reference}" is not yours to read while ${review}'s paired Sweeps run: each pair sweeps without the others' work`,
          `Leave session out to read your own history; the rest opens when ${review} settles.`
        )
      ),
    Ambiguous: ({ reference, candidates }) =>
      Effect.fail(
        rejection(
          "E-AMBIGUOUS",
          `"${reference}" matches ${candidates.length} sessions: ${candidates
            .slice(0, 5)
            .map((session) => sessionLine(session, caller))
            .join("; ")}`,
          "Name the session by its full id."
        )
      ),
  });

const ListInput = Schema.Struct({
  scope: Schema.optionalKey(
    Schema.Literals(["workspace", "host"]).annotate({
      description: "Sessions in your Workspace (default) or on the whole Host.",
    })
  ),
  query: Schema.optionalKey(
    Schema.String.annotate({ description: "Only sessions whose title or id contains this." })
  ),
  limit: Schema.optionalKey(Limit(50)),
});

const ACTION_FIX = {
  start: "Change what the reason names and start again.",
  send: "If it is working, wait for its Turn to end (read_history shows it) and send again, or stop it first.",
  stop: "Call sessions to check the session's state.",
} as const;

/** A refused start, send or stop as a finding that says what failed and what to do. */
const actionRefusal = (
  verb: keyof typeof ACTION_FIX,
  error: CommandRejected | NotFound | NotGranted | StartRefusal
) => {
  if ("reason" in error && error.reason === SUBAGENT_CREATION_REFUSAL)
    return rejection("E-SUBAGENT-DEPTH", error.reason, ASK_PARENT_TO_START);

  return Match.value(error).pipe(
    Match.tag("StartRefusal", ({ field, problem, expected }) =>
      rejection(
        "E-INPUT",
        `Invalid input for session_control: ${field} ${problem}.`,
        `Send ${field} as ${expected}.`
      )
    ),
    Match.tag("NotFound", ({ what, id }) =>
      rejection(
        "E-NOT-FOUND",
        `No ${what} "${id}" on this Host`,
        what === "workspace"
          ? "Leave workspaceId out to use yours, or give cwd: a directory in the Workspace."
          : "Call sessions to find its id."
      )
    ),
    Match.tag("NotGranted", ({ what, needed, reason }) =>
      rejection(
        "E-NOT-GRANTED",
        reason ?? `${what} needs the ${needed ?? "owner's"} Grant`,
        "Ask the user to approve it in the Desktop App, then try again."
      )
    ),
    Match.tag("CommandRejected", ({ reason }) =>
      rejection("E-SESSION-ACTION", reason, ACTION_FIX[verb])
    ),
    Match.exhaustive
  );
};

const SESSION_REFERENCE =
  "A session is named by its id, a unique prefix of at least 6 characters of the part after session_ or ses_, or its exact title.";

const DESCRIBE_SESSIONS = `List agent sessions on this Host, newest first: id, title, Harness, Session State, Turns. Read one with read_history; start, message or stop one with session_control. ${SESSION_REFERENCE}`;

const DESCRIBE_CONTROL =
  "Start, send to or stop an agent session on this Host. Use a Subagent for help inside this Turn and a Constellation for planned multi-part work. Start a session only when the user asks, the work needs another Workspace or Harness, or the user will carry it on. Starts use your Workspace and Host session defaults unless overridden. Start where: cwd (a directory in a Workspace or one of its Worktrees: the session runs in that Worktree), placement (NewWorktree, or ExistingWorktree by path), workspaceId (an id or name). The result says where it runs and what to call next. send and stop take the session's full id (sessions lists them). Grant Approvals and the Starter budget apply. A Polaris Subagent can't start sessions; ask the parent's agent.";

const controlCommands = defineCommands(DaemonRpcs)
  .filter((command) => ["session.start", "session.send", "session.stop"].includes(command.name))
  .map((command) =>
    command.name === "session.start"
      ? {
          ...command,
          payloadSchema: Schema.Struct(Struct.omit(AgentStartInput.fields, ["verb"])),
        }
      : command
  );

const compactControl = compactCommandTool("session_control", DESCRIBE_CONTROL, controlCommands);

const requestIdProperty = Schema.toJsonSchemaDocument(RequestId).schema;

/** Every verb acts, so each takes `requestId`; the flat SDK projection does too. */
const withActionRequestId = (tool: typeof compactControl) => ({
  ...tool,
  inputSchema: {
    ...tool.inputSchema,
    oneOf: tool.inputSchema.oneOf.map((alternative) => ({
      ...alternative,
      properties: { ...alternative.properties, requestId: requestIdProperty },
    })),
  },
  sdkInputSchema: withRequestId(tool.sdkInputSchema),
});

/** Read-only: finding a session to read costs no approval (ENG-1237, M17). */
export const sessionsTool = (caller: SessionId, sessions: SessionTools): BoundTool =>
  sessionTool(
    "sessions",
    DESCRIBE_SESSIONS,
    ListInput,
    (input) =>
      sessions
        .listSessions(caller, {
          scope: input.scope ?? "workspace",
          query: input.query ?? null,
          limit: input.limit ?? 20,
        })
        .pipe(
          Effect.mapError(() => readFailed),
          Effect.flatMap(
            answer(
              caller,
              "Search one with search_history, read it with read_history, or act on it with session_control."
            )
          )
        ),
    { annotations: READ_ONLY }
  );

/** start, send and stop: each commits under the call's id, so a retry never acts twice. */
export const sessionControlTool = (
  caller: SessionId,
  sessions: SessionTools,
  ids: Idempotency = idempotency()
): BoundTool => ({
  ...withActionRequestId(compactControl),
  call: sessionTool(
    "session_control",
    DESCRIBE_CONTROL,
    AgentControlInput,
    (input) => {
      const control = sessions.control;

      if (control === undefined)
        return Effect.fail(
          rejection("E-UNAVAILABLE", "Session actions are unavailable", "Use the Desktop App.")
        );

      return CallCommandId.pipe(
        Effect.flatMap((id) => control(caller, input, id ?? undefined)),
        Effect.map((body) => text([body])),
        Effect.mapError((error) => actionRefusal(input.verb, error))
      );
    },
    { mutates: { sessionId: caller, ids } }
  ).call,
});

export const searchHistoryTool = (caller: SessionId, sessions: SessionTools): BoundTool =>
  sessionTool(
    "search_history",
    "Search session history for words and get short snippets with their Turn numbers, instead of reading whole transcripts: earlier work in your own session (including what compaction dropped) or past sessions. Matches prompts, replies, steers, commands with output, tool calls, file changes and plans that contain every word of query (case-insensitive). scope is session (default: yours, or the one named by session), workspace or host. Newest first.",
    Schema.Struct({
      query: Schema.NonEmptyString.annotate({
        description: "Words that must all appear, case-insensitive.",
      }),
      scope: Schema.optionalKey(Scope),
      session: Schema.optionalKey(
        Schema.NonEmptyString.annotate({
          description: "With scope session: a session id, id prefix or exact title; default yours.",
        })
      ),
      limit: Schema.optionalKey(Limit(50)),
    }),
    (input) =>
      sessions
        .searchHistory(caller, {
          query: input.query,
          scope: input.scope ?? "session",
          session: input.session ?? null,
          limit: input.limit ?? 20,
        })
        .pipe(
          Effect.mapError(() => readFailed),
          Effect.flatMap(answer(caller, "Read a match in full with read_history and since."))
        ),
    { annotations: READ_ONLY }
  );

export const readHistoryTool = (caller: SessionId, sessions: SessionTools): BoundTool =>
  sessionTool(
    "read_history",
    "Read a session's Turns as compact text: prompts, replies, commands with output tails, file changes. session is an id, id prefix or exact title (default: your own). turns is how many (default 2, at most 10); since starts from that Turn number, so search_history's Turn numbers open here. turn is a Turn id, as origins gives it: it opens that Turn in whichever session holds it (default turns 1; more reads the Turns after it). Use turn and replyOffset to page a long final reply, starting at a zero-based character offset.",
    Schema.Struct({
      session: Schema.optionalKey(
        Schema.NonEmptyString.annotate({
          description: "A session id, id prefix or exact title; default your own.",
        })
      ),
      turns: Schema.optionalKey(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 })).annotate({
          description: "How many Turns: 1 to 10, default 2 (1 with turn).",
        })
      ),
      since: Schema.optionalKey(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
          description: "The Turn number to start from, as search_history gives it.",
        })
      ),
      turn: Schema.optionalKey(
        Schema.NonEmptyString.annotate({
          description:
            "A Turn id, as origins gives it; opens that Turn in whichever session holds it.",
        })
      ),
      replyOffset: Schema.optionalKey(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
          description:
            "With turn, page its final assistant reply at this zero-based character offset instead of listing the transcript.",
        })
      ),
    }),
    (input) => {
      if (input.replyOffset !== undefined && input.turn === undefined)
        return Effect.fail(
          rejection(
            "E-INPUT",
            "replyOffset needs a Turn id",
            "Pass turn, or omit replyOffset to read the transcript."
          )
        );

      const options = {
        session: input.session ?? null,
        turns: input.turns ?? (input.turn === undefined ? 2 : 1),
        since: input.since ?? null,
        turn: input.turn ?? null,
      };

      return sessions
        .readHistory(
          caller,
          input.replyOffset === undefined ? options : { ...options, replyOffset: input.replyOffset }
        )
        .pipe(
          Effect.mapError(() => readFailed),
          Effect.flatMap(answer(caller, "Continue with what you found."))
        );
    },
    { annotations: READ_ONLY }
  );

export const historyTools = (
  caller: SessionId,
  sessions: SessionTools,
  ids: Idempotency = idempotency()
) => [
  sessionsTool(caller, sessions),
  sessionControlTool(caller, sessions, ids),
  searchHistoryTool(caller, sessions),
  readHistoryTool(caller, sessions),
  originsTool(caller, sessions),
];
