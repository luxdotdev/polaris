import { SendInput, SessionControlInput, StartInput, StopInput } from "../sessions/control.ts";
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
import { Effect, Match, Schema } from "effect";
import type { StartRefusal } from "../sessions/placement.ts";
import { fieldRejection } from "./inputIssue.ts";
import { HistoryOutcome, sessionLine } from "../sessions/history.ts";
import type { SessionTools } from "../sessions/index.ts";
import { rejection, type BoundTool } from "./shared.ts";
import { sessionTool, text } from "./session.ts";
import { originsTool } from "./origins.ts";

const Scope = Schema.Literals(["session", "workspace", "host"]);

const Limit = (maximum: number) => Schema.Int.check(Schema.isBetween({ minimum: 1, maximum }));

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
  verb: Schema.optionalKey(Schema.Literal("list")),
  scope: Schema.optionalKey(Schema.Literals(["workspace", "host"])),
  query: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Limit(50)),
});

const SessionInput = Schema.Union([ListInput, SessionControlInput]);

const VERBS = { list: ListInput, start: StartInput, send: SendInput, stop: StopInput } as const;

const Verb = Schema.Struct({
  verb: Schema.optionalKey(Schema.Literals(["list", "start", "send", "stop"])),
});

/** Decodes against the one verb's schema, so a refusal names that verb's field rather than the union's. */
const decodeSessions = (input: typeof Schema.Json.Type) =>
  Schema.decodeUnknownEffect(Verb)(input, { onExcessProperty: "ignore" }).pipe(
    Effect.mapError((error) => fieldRejection("sessions", Verb, input, error)),
    Effect.flatMap(({ verb }) => {
      const schema = VERBS[verb ?? "list"];

      return Schema.decodeUnknownEffect(schema)(input, { onExcessProperty: "error" }).pipe(
        Effect.mapError((error) =>
          fieldRejection(`sessions ${verb ?? "list"}`, schema, input, error)
        )
      );
    })
  );

const ACTION_FIX = {
  start: "Change what the reason names and start again.",
  send: "If it is working, wait for its Turn to end (read_history shows it) and send again, or stop it first.",
  stop: "Call sessions with verb list to check the session's state.",
} as const;

/** A refused start, send or stop as a finding that says what failed and what to do. */
const actionRefusal = (
  verb: keyof typeof ACTION_FIX,
  error: CommandRejected | NotFound | NotGranted | StartRefusal
) =>
  Match.value(error).pipe(
    Match.tag("StartRefusal", ({ field, problem, expected }) =>
      rejection("E-INPUT", `sessions start: ${field}: ${problem}`, `Give ${field} as ${expected}.`)
    ),
    Match.tag("NotFound", ({ what, id }) =>
      rejection(
        "E-NOT-FOUND",
        `No ${what} "${id}" on this Host`,
        what === "workspace"
          ? "Leave workspaceId out to use yours, or give cwd: a directory in the Workspace."
          : "Call sessions with verb list to find its id."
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

const DESCRIBE_SESSIONS =
  "List/start/send/stop agent sessions on this Host. Use a Subagent for help inside this Turn and a Constellation for planned multi-part work. Start a session only when the user asks, the work needs another Workspace or Harness, or the user will carry it on. Starts use your Workspace and Host session defaults unless overridden. Start where: cwd (a directory in a Workspace or one of its Worktrees: the session runs in that Worktree), placement (NewWorktree, or ExistingWorktree by path), workspaceId (an id or name). The result says where it runs. Grant Approvals and the Starter budget apply.";

const sessionCommands = defineCommands(DaemonRpcs)
  .filter((command) =>
    ["session.list", "session.start", "session.send", "session.stop"].includes(command.name)
  )
  .map((command) => {
    if (command.name === "session.list") return { ...command, payloadSchema: ListInput };

    return command.name === "session.start"
      ? { ...command, generated: [...(command.generated ?? []), "workspaceId", "harness"] }
      : command;
  });

export const sessionsTool = (caller: SessionId, sessions: SessionTools): BoundTool => ({
  ...compactCommandTool("sessions", DESCRIBE_SESSIONS, sessionCommands),
  call: sessionTool(
    "sessions",
    DESCRIBE_SESSIONS,
    SessionInput,
    (input) => {
      if (Schema.is(SessionControlInput)(input)) {
        if (sessions.control === undefined)
          return Effect.fail(
            rejection("E-UNAVAILABLE", "Session actions are unavailable", "Use the Desktop App.")
          );

        return sessions.control(caller, input).pipe(
          Effect.map((body) => text([body])),
          Effect.mapError((error) => actionRefusal(input.verb, error))
        );
      }

      return sessions
        .listSessions(caller, {
          scope: input.scope ?? "workspace",
          query: input.query ?? null,
          limit: input.limit ?? 20,
        })
        .pipe(
          Effect.mapError(() => readFailed),
          Effect.flatMap(
            answer(caller, "Search one with search_history, or read it with read_history.")
          )
        );
    },
    decodeSessions
  ).call,
});

export const searchHistoryTool = (caller: SessionId, sessions: SessionTools): BoundTool =>
  sessionTool(
    "search_history",
    "Search session history for words and get short snippets with their Turn numbers, instead of reading whole transcripts: earlier work in your own session (including what compaction dropped) or past sessions. Matches prompts, replies, steers, commands with output, tool calls, file changes and plans that contain every word of query (case-insensitive). scope is session (default: yours, or the one named by session), workspace or host. Newest first.",
    Schema.Struct({
      query: Schema.NonEmptyString,
      scope: Schema.optionalKey(Scope),
      session: Schema.optionalKey(Schema.NonEmptyString),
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
        )
  );

export const readHistoryTool = (caller: SessionId, sessions: SessionTools): BoundTool =>
  sessionTool(
    "read_history",
    "Read a session's Turns as compact text: prompts, replies, commands with output tails, file changes. session is an id, id prefix or exact title (default: your own). turns is how many (default 2, at most 10); since starts from that Turn number, so search_history's Turn numbers open here. turn is a Turn id, as origins gives it: it opens that Turn in whichever session holds it (default turns 1; more reads the Turns after it), so origins then read_history shows the full request behind a line.",
    Schema.Struct({
      session: Schema.optionalKey(Schema.NonEmptyString),
      turns: Schema.optionalKey(Limit(10)),
      since: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
      turn: Schema.optionalKey(Schema.NonEmptyString),
    }),
    (input) =>
      sessions
        .readHistory(caller, {
          session: input.session ?? null,
          turns: input.turns ?? (input.turn === undefined ? 2 : 1),
          since: input.since ?? null,
          turn: input.turn ?? null,
        })
        .pipe(
          Effect.mapError(() => readFailed),
          Effect.flatMap(answer(caller, "Continue with what you found."))
        )
  );

export const historyTools = (caller: SessionId, sessions: SessionTools) => [
  sessionsTool(caller, sessions),
  searchHistoryTool(caller, sessions),
  readHistoryTool(caller, sessions),
  originsTool(caller, sessions),
];
