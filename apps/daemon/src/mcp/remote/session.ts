/**
 * `session` (apps/gateway/README.md): reads any Agent Session of this Host, its state, what it
 * changed and the tail of its transcript; with `file`, one changed file's diff; with `reply`,
 * first sends a Turn to a session this Remote Agent started; with `wait`, holds until it stops
 * working, woken by its own commits.
 */
import {
  Actor,
  type AgentSession,
  Command,
  CommandId,
  REMOTE_TOOL_TEXT_MAX,
  type RemoteSessionRef,
  type SessionToolInput,
  type TurnItem,
} from "@polaris/protocol";
import { Effect, Match, Predicate, Result, type Schema, Stream } from "effect";
import type { ReadModel } from "../../store/model.ts";
import { type TranscriptTurn, transcriptText } from "../sessions/transcript.ts";
import {
  changesDiff,
  changesSummary,
  oneFileDiff,
  type SessionChanges,
  sessionChanges,
} from "./changes.ts";
import {
  callerKey,
  type RemoteCaller,
  type RemotePorts,
  sessionName,
  sessionRef,
  startedBy,
} from "./ports.ts";
import { fail, ok } from "./results.ts";

/** Turns read for the tail; the newest is kept first, as `read_worker` renders them. */
const TAIL_TURNS = 4;

/** The most the transcript's tail takes, whatever the diff leaves. */
const TAIL_BUDGET = 14_000;

/** The transcript keeps at least this much when the diff wants the rest; it is cut first. */
const TRANSCRIPT_FLOOR = 3_000;

/** What the transcript's title, its `Earlier turns` line and the separators may take. */
const TRANSCRIPT_SLACK = 300;

/** A command's output in the tail: its last lines, each clipped, so prose and the diff get the room. */
const OUTPUT_LINES = 3;

const OUTPUT_LINE_MAX = 200;

const PREFIX_MIN = 6;

const working = (state: AgentSession["state"]) => state === "starting" || state === "working";

/** The sessions `name` names: its id, a unique prefix of 6+ of its name, or its exact title. */
export const sessionsNamed = (model: ReadModel, name: string): ReadonlyArray<AgentSession> => {
  const sessions = [...model.sessions.values()].map((record) => record.session);
  const exact = sessions.filter((session) => session.id === name);

  if (exact.length > 0) return exact;
  const short = name.replace(/^session_/, "");

  const prefixed =
    short.length >= PREFIX_MIN
      ? sessions.filter((session) => session.id.replace(/^session_/, "").startsWith(short))
      : [];

  return prefixed.length > 0 ? prefixed : sessions.filter((session) => session.title === name);
};

const ago = (since: string, at: number) => {
  const seconds = Math.max(0, Math.round((at - Date.parse(since)) / 1000));

  if (seconds < 90) return `${seconds} s`;

  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} min`;

  return seconds < 48 * 3600
    ? `${Math.round(seconds / 3600)} h`
    : `${Math.round(seconds / 86_400)} d`;
};

interface Lines {
  readonly first: string;
  readonly next: string;
}

const linesFor = (
  session: AgentSession,
  label: string,
  pendingTitle: string | null,
  waited: number,
  at: number
): Lines =>
  Match.value(session.state).pipe(
    Match.whenOr("starting", "working", () => ({
      first: `${label} is still Working${waited > 0 ? ` after ${waited} s` : ""}.`,
      next: `session {session: "${sessionName(session)}", wait: 45} holds until it finishes or needs the user.`,
    })),
    Match.when("needs-you", () => ({
      first: `${label} needs the user${pendingTitle === null ? "" : `: it is waiting for approval to ${pendingTitle}`}.`,
      next: "Only the user can answer, in the Polaris Desktop App or on their phone. You cannot approve it. Tell the user, then call session again with wait: 45.",
    })),
    Match.when("idle", () => ({
      first: `${label} is Idle: it finished ${ago(session.updatedAt, at)} ago.`,
      next: `session {session: "${sessionName(session)}", reply: "…"} sends it more work.`,
    })),
    Match.when("failed", () => ({
      first: `${label} Failed.`,
      next: "Tell the user; a reply retries with new instructions.",
    })),
    Match.when("limited", () => ({
      first: `${label} is at a usage limit${session.limitResetsAt == null ? "" : ` until ${session.limitResetsAt}`}.`,
      next: "Wait, or delegate with another harness.",
    })),
    Match.when("in-terminal", () => ({
      first: `${label} is open in the user's terminal.`,
      next: "Only the user can bring it back.",
    })),
    Match.when("dormant", () => ({
      first: `${label} is Dormant (idle ${ago(session.updatedAt, at)}); a reply wakes it.`,
      next: `session {session: "${sessionName(session)}", reply: "…"} wakes it with more work.`,
    })),
    Match.when("archived", () => ({
      first: `${label} is archived.`,
      next: "Read only; delegate new work.",
    })),
    Match.exhaustive
  );

/** Holds until the session is no longer Starting or Working, or `seconds` pass. */
const waitFor = (ports: RemotePorts, session: AgentSession, seconds: number) =>
  Effect.scoped(
    Effect.gen(function* () {
      const commits = yield* ports.store.subscribe({ sessionId: session.id });

      const settled = Effect.map(
        ports.store.model,
        (model) => !working(model.sessions.get(session.id)?.session.state ?? "archived")
      );

      if (yield* settled) return;
      yield* commits.pipe(
        Stream.mapEffect(() => settled),
        Stream.takeUntil((done) => done),
        Stream.runDrain,
        Effect.timeoutOption(`${seconds} seconds`)
      );
    })
  );

const lastLines = (output: string) => {
  const lines = output.trimEnd().split("\n");

  const kept = lines
    .slice(-OUTPUT_LINES)
    .map((line) => (line.length > OUTPUT_LINE_MAX ? `${line.slice(0, OUTPUT_LINE_MAX)}…` : line));

  return lines.length > OUTPUT_LINES
    ? [`… ${lines.length - OUTPUT_LINES} earlier lines`, ...kept].join("\n")
    : kept.join("\n");
};

const compact = (item: TurnItem): TurnItem =>
  Predicate.isTagged(item, "CommandExecution") ? { ...item, output: lastLines(item.output) } : item;

/** The newest Turns, read once; `render` writes them as compact text within a budget. */
const tail = Effect.fnUntraced(function* (ports: RemotePorts, session: AgentSession) {
  const model = yield* ports.store.model;

  const turns = yield* ports.store.readTurns({
    sessionId: session.id,
    beforeIndex: null,
    limit: TAIL_TURNS,
  });

  const items = yield* ports.store.readTurnItems({
    turnIds: turns.map((turn) => turn.id),
    upTo: model.sequence,
  });

  const entries: ReadonlyArray<TranscriptTurn> = turns.map((turn) => ({
    turn,
    items: (items.get(turn.id) ?? []).map(compact),
  }));

  const earlier = turns[0]?.index ?? 0;

  return (budget: number) => {
    const text = transcriptText(`${session.title} · ${session.harness}`, entries, budget);

    return earlier > 0
      ? `${text}\n\nEarlier turns (${earlier}) are not shown; the user reads them in Polaris.`
      : text;
  };
});

/** State, changes, transcript and diff within `room`: the transcript is cut first, to its floor. */
const readBody = Effect.fnUntraced(function* (
  ports: RemotePorts,
  session: AgentSession,
  changes: SessionChanges,
  room: number
) {
  const summary = changesSummary(changes);
  const render = yield* tail(ports, session);
  const left = room - summary.length - 4;
  const full = render(Math.min(TAIL_BUDGET, left - TRANSCRIPT_SLACK));
  const wanted = changesDiff(changes, Number.POSITIVE_INFINITY, sessionName(session)).length;

  const transcript =
    full.length + wanted <= left
      ? full
      : render(Math.max(TRANSCRIPT_FLOOR, left - wanted) - TRANSCRIPT_SLACK);

  const diff = changesDiff(changes, left - transcript.length, sessionName(session));

  return [summary, transcript, diff].filter((part) => part !== "").join("\n\n");
});

/** One changed file's diff, for `file`; an error lists the paths it can take. */
const fileResult = (
  session: AgentSession,
  changes: SessionChanges,
  path: string,
  room: number,
  lines: Lines,
  ref: RemoteSessionRef
) => {
  const found = oneFileDiff(changes, path, room);

  if ("text" in found) return ok(`${lines.first}\n\n${found.text}`, lines.next, ref);

  if ("unavailable" in found)
    return ok(`${lines.first}\n\nChanges: ${found.unavailable}`, lines.next, ref);
  const listed = found.unknown.slice(0, 10).join(", ");

  return fail(
    "E-FILE-UNCHANGED",
    `${sessionName(session)} did not change ${path}`,
    found.unknown.length === 0
      ? "It changed no files; call session without file."
      : `Pass a path it changed: ${listed}${found.unknown.length > 10 ? ", …" : ""}.`
  );
};

const replyRefusal = (caller: RemoteCaller, session: AgentSession, label: string, host: string) => {
  if (!caller.config.grant.includes("turn"))
    return fail(
      "E-NOT-GRANTED",
      `Remote agents may not send turns on ${host}`,
      "The user changes what remote agents may do in Settings › Remote Access."
    );

  // A reply to another's session would raise an Approval (ENG-1192); until then it is refused.
  if (!startedBy(session.starter, caller.agent))
    return fail(
      "E-NOT-GRANTED",
      `${sessionName(session)} was not started by you; only the user can send it a turn`,
      "Delegate a new session, or ask the user to send it."
    );

  return Match.value(session.state).pipe(
    Match.whenOr("archived", "in-terminal", (state) =>
      fail(
        "E-SESSION-CLOSED",
        `${label} is ${state === "archived" ? "archived" : "open in the user's terminal"}`,
        "Delegate new work instead."
      )
    ),
    Match.when("needs-you", () =>
      fail(
        "E-NEEDS-USER",
        `${sessionName(session)} is waiting for the user's approval; a reply cannot answer it`,
        "Tell the user to answer in Polaris, then call again."
      )
    ),
    Match.whenOr("starting", "working", () =>
      fail(
        "E-SESSION-BUSY",
        `${sessionName(session)} is Working; a reply would interrupt nothing and was not sent`,
        "Call session with wait: 45, then reply once it is Idle."
      )
    ),
    Match.orElse(() => null)
  );
};

export const sessionTool = Effect.fn("remote.session")(function* (
  ports: RemotePorts,
  caller: RemoteCaller,
  input: SessionToolInput,
  raw: typeof Schema.Json.Type
) {
  const host = caller.config.hostName;
  const model = yield* ports.store.model;
  const named = sessionsNamed(model, input.session);

  if (named.length === 0)
    return fail(
      "E-SESSION-UNKNOWN",
      `No session matches "${input.session}" on ${host}`,
      "Pass a name hosts lists; a prefix needs 6 or more characters."
    );

  if (named.length > 1)
    return fail(
      "E-AMBIGUOUS",
      `"${input.session}" matches ${named.length} sessions: ${named.map((s) => `${sessionName(s)} on ${host}`).join(", ")}`,
      "Pass the full name, and host."
    );
  const found = named[0]!;
  const label = `${sessionName(found)} on ${host}`;

  const workspaceOf = (session: AgentSession) =>
    model.workspaces.get(session.workspaceId)?.name ?? "";

  if (input.reply !== undefined) {
    const refusal = replyRefusal(caller, found, label, host);

    if (refusal !== null) return refusal;
    const call = ports.idempotency.begin(callerKey(caller), "session", input.requestId, raw);

    const sent = yield* ports
      .dispatch({
        commandId: CommandId.make(call.id),
        command: Command.cases.SendTurn.make({
          sessionId: found.id,
          prompt: input.reply,
          attachments: [],
        }),
        deviceLabel: caller.agent.name,
        actor: Actor.cases.RemoteAgent.make({
          clientId: caller.agent.clientId,
          name: caller.agent.name,
        }),
      })
      .pipe(Effect.result);

    if (Result.isFailure(sent)) {
      call.rejected();

      return fail(
        "E-REPLY",
        `${label} did not take the reply: ${sent.failure.message}`,
        "Call session to see its state, then try again.",
        sessionRef(found, workspaceOf(found), caller.agent)
      );
    }
  }

  const wait = input.wait ?? 0;

  if (wait > 0) yield* waitFor(ports, found, wait);
  const now = (yield* ports.store.model).sessions.get(found.id);
  const session = now?.session ?? found;
  const pending = now === undefined ? undefined : [...now.pending.values()][0];
  const lines = linesFor(session, label, pending?.title ?? null, wait, Date.now());
  const ref = sessionRef(session, workspaceOf(session), caller.agent);
  const changes = yield* sessionChanges(ports, session);
  const room = REMOTE_TOOL_TEXT_MAX - `Next: ${lines.next}`.length - lines.first.length - 4;

  if (input.file === undefined)
    return ok(
      `${lines.first}\n\n${yield* readBody(ports, session, changes, room)}`,
      lines.next,
      ref
    );

  return fileResult(session, changes, input.file, room, lines, ref);
});
