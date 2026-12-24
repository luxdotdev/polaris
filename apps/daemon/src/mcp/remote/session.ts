/**
 * `session` (apps/gateway/README.md): reads a visible Agent Session of this Host, its state, what it
 * changed and the tail of its transcript; with `file`, one changed file's diff; with `wait`,
 * holds until it stops working, woken by its own commits. It never acts.
 */
import {
  type AgentSession,
  REMOTE_TOOL_TEXT_MAX,
  type RemoteSessionRef,
  type SessionToolInput,
  type TurnItem,
} from "@polaris/protocol";
import { Effect, Match, Predicate, Stream } from "effect";
import type { ReadModel } from "../../store/model.ts";
import { readWithSessionPrivacy } from "../../sharedMemory/crossSession.ts";
import { type TranscriptTurn, transcriptText } from "../sessions/transcript.ts";
import {
  changesDiff,
  changesSummary,
  oneFileDiff,
  type SessionChanges,
  sessionChanges,
} from "./changes.ts";
import {
  type RemoteCaller,
  type RemotePorts,
  remoteHold,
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

/**
 * The sessions `name` names: its id, a unique prefix of 6+ of its name, or its exact title as a
 * Remote Agent is shown it, so a held session's own title answers as an unknown one (V-522).
 */
export const sessionsNamed = Effect.fnUntraced(function* (
  model: ReadModel,
  name: string,
  hides: RemotePorts["store"]["memoryPrivacy"]["exposed"]
): Effect.fn.Return<ReadonlyArray<AgentSession>> {
  const sessions = [...model.sessions.values()].flatMap(({ session }) =>
    hides(session.id) ? [] : [session]
  );

  const exact = sessions.filter((session) => session.id === name);

  if (exact.length > 0) return exact;
  const short = name.replace(/^session_/, "");

  const prefixed =
    short.length >= PREFIX_MIN
      ? sessions.filter((session) => session.id.replace(/^session_/, "").startsWith(short))
      : [];

  if (prefixed.length > 0) return prefixed;
  const held = yield* remoteHold(model);

  return sessions.filter((session) => held(session).shown.title === name);
});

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

/** The Next line for a session the caller may not send work to. */
export const NOT_YOURS = "Only the user can give it more work; or delegate a new session.";

/** Whether `delegate {session}` would send this caller's Turn, Grant and Starter allowing. */
export const maySend = (caller: RemoteCaller, session: AgentSession) =>
  caller.config.grant.includes("turn") && startedBy(session.starter, caller.agent);

const linesFor = (
  session: AgentSession,
  label: string,
  pendingTitle: string | null,
  waited: number,
  at: number,
  canSend: boolean
): Lines => {
  const send = `delegate {session: "${sessionName(session)}", prompt: "…"}`;

  return Match.value(session.state).pipe(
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
      next: canSend ? `${send} sends it more work.` : NOT_YOURS,
    })),
    Match.when("failed", () => ({
      first: `${label} Failed.`,
      next: canSend
        ? `Tell the user; ${send} retries with new instructions.`
        : `Tell the user. ${NOT_YOURS}`,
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
      first: `${label} is Dormant (idle ${ago(session.updatedAt, at)})${canSend ? "; more work wakes it" : ""}.`,
      next: canSend ? `${send} wakes it with more work.` : NOT_YOURS,
    })),
    Match.when("archived", () => ({
      first: `${label} is archived.`,
      next: "Read only; delegate new work.",
    })),
    Match.exhaustive
  );
};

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
    const text = transcriptText(`${session.title} · ${session.harness}`, entries, {
      limit: budget,
    });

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

const unavailableSession = (label: string, host: string) =>
  fail(
    "E-SESSION-UNKNOWN",
    `No session matches "${label}" on ${host}`,
    "Pass a name hosts lists; a prefix needs 6 or more characters."
  );

const render = Effect.fnUntraced(function* (
  ports: RemotePorts,
  caller: RemoteCaller,
  input: SessionToolInput,
  found: AgentSession
) {
  const model = yield* ports.store.model;
  const now = model.sessions.get(found.id);
  const label = `${sessionName(found)} on ${caller.config.hostName}`;
  const wait = input.wait ?? 0;
  const session = now?.session ?? found;
  const pending = now === undefined ? undefined : [...now.pending.values()][0];
  const canSend = maySend(caller, session);

  const { review, shown } = (yield* remoteHold(model))(session);

  // An Approval's title quotes what the pair is doing.
  const title = review === null ? (pending?.title ?? null) : null;
  const lines = linesFor(session, label, title, wait, Date.now(), canSend);

  const ref = sessionRef(
    shown,
    model.workspaces.get(session.workspaceId)?.name ?? "",
    caller.agent
  );

  if (review !== null)
    return ok(
      `${lines.first}\n\nIt sweeps for ${review}: no agent reads its transcript or changes until ${review} settles.`,
      lines.next,
      ref
    );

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

export const sessionTool = Effect.fn("remote.session")(function* (
  ports: RemotePorts,
  caller: RemoteCaller,
  input: SessionToolInput
) {
  const host = caller.config.hostName;

  const named = yield* sessionsNamed(
    yield* ports.store.model,
    input.session,
    ports.store.memoryPrivacy.exposed
  );

  const [found] = named;

  if (found === undefined) return unavailableSession(input.session, host);

  if (named.length > 1)
    return fail(
      "E-AMBIGUOUS",
      `"${input.session}" matches ${named.length} sessions: ${named.map((s) => `${sessionName(s)} on ${host}`).join(", ")}`,
      "Pass the full name, and host."
    );
  const wait = input.wait ?? 0;

  if (wait > 0) yield* waitFor(ports, found, wait);

  return yield* readWithSessionPrivacy(ports.store, null, ({ hides }) =>
    hides(found.id)
      ? Effect.succeed(unavailableSession(input.session, host))
      : render(ports, caller, input, found)
  );
});
