/**
 * `session` (apps/gateway/README.md): reads any Agent Session of this Host, its state and the
 * tail of its transcript; with `reply`, first sends a Turn to a session this Remote Agent
 * started; with `wait`, holds until it stops working, woken by its own commits.
 */
import {
  Actor,
  type AgentSession,
  Command,
  CommandId,
  type SessionToolInput,
} from "@polaris/protocol";
import { Effect, Match, Result, type Schema, Stream } from "effect";
import type { ReadModel } from "../../store/model.ts";
import { transcriptText } from "../sessions/transcript.ts";
import {
  callerKey,
  type RemoteCaller,
  type RemotePorts,
  sessionName,
  sessionRef,
  startedBy,
} from "./ports.ts";
import { fail, ok } from "./results.ts";

/** Turns read for the tail; the newest is kept whole first, as `read_history` renders them. */
const TAIL_TURNS = 4;

/** What the first line and the tail leave of the budget for the `Next:` line and margins. */
const TAIL_BUDGET = 14_000;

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

/** The newest Turns as compact text, within the tail's budget. */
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

  const text = transcriptText(
    `${session.title} · ${session.harness}`,
    turns.map((turn) => ({ turn, items: items.get(turn.id) ?? [] }))
  );

  const earlier = (turns[0]?.index ?? 0) > 0 ? turns[0]!.index : 0;
  const cut = text.length > TAIL_BUDGET ? `${text.slice(0, TAIL_BUDGET)}\n… (cut)` : text;

  return earlier > 0
    ? `${cut}\n\nEarlier turns (${earlier}) are not shown; the user reads them in Polaris.`
    : cut;
});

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
  const transcript = yield* tail(ports, session);

  return ok(
    `${lines.first}\n\n${transcript}`,
    lines.next,
    sessionRef(session, workspaceOf(session), caller.agent)
  );
});
