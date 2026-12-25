/**
 * Session history for every agent: list the Host's sessions, search their Turns for words,
 * and read one's Turns (`sessions`, `search_history`, `read_history`).
 */
import { type AgentSession, type SessionId, type Turn, TurnId, TurnItem } from "@polaris/protocol";
import { Data, Effect, Match } from "effect";
import {
  type PairingVisibility,
  pairingVisibility,
  type TranscriptHold,
  transcriptHold,
  withoutWords,
} from "../../constellation/sweeps/index.ts";
import type { EventStore } from "../../store/EventStore.ts";
import type { ReadModel } from "../../store/model.ts";
import type { ServiceError } from "../../services.ts";
import { readTranscript } from "./read.ts";
import { replyPage } from "./replyPage.ts";
import { type SessionReadAccess, readWithSessionPrivacy } from "../../sharedMemory/crossSession.ts";

export type HistoryScope = "session" | "workspace" | "host";

export type HistoryOutcome = Data.TaggedEnum<{
  Text: { readonly text: string };
  /** The calling session isn't on this Daemon. */
  NoCaller: Record<never, never>;
  NotFound: { readonly reference: string };
  Ambiguous: { readonly reference: string; readonly candidates: ReadonlyArray<AgentSession> };
  /** A session the caller may not read while `review`'s paired Sweeps run (`transcriptHold`). */
  Withheld: { readonly reference: string; readonly review: string };
}>;

export const HistoryOutcome = Data.taggedEnum<HistoryOutcome>();

/** A session reference that didn't resolve; the tool answers with its outcome. */
class Unresolved extends Data.TaggedError("Unresolved")<{ readonly outcome: HistoryOutcome }> {}

export interface ListOptions {
  readonly scope: Exclude<HistoryScope, "session">;
  /** Words every listed title contains; null lists all. */
  readonly query: string | null;
  readonly limit: number;
}

export interface SearchOptions {
  readonly query: string;
  readonly scope: HistoryScope;
  /** With scope `session`: an id, id prefix or exact title; null for the caller's own. */
  readonly session: string | null;
  readonly limit: number;
}

export interface ReadOptions {
  readonly session: string | null;
  readonly turns: number;
  readonly since: number | null;
  /** A Turn id: read from that Turn on, in `session` or (when null) whichever session holds it. */
  readonly turn?: string | null;
  /** Page the selected Turn's final reply instead of rendering the compact transcript. */
  readonly replyOffset?: number;
}

/** A search reads at most this many Turns, newest first, then says it stopped. */
export const SEARCH_TURN_BUDGET = 2_000;

const PAGE_TURNS = 100;

const SNIPPET_BEFORE = 120;

const SNIPPET_AFTER = 160;

const PREFIX_MINIMUM = 6;

/** Earlier history calls echo their own matches; searching them again is only noise. */
const HISTORY_TOOL = /(?:^|[_.])(?:search_history|read_history)$/;

interface Blob {
  readonly source: string;
  readonly text: string;
}

const itemBlob = Match.type<TurnItem>().pipe(
  Match.tagsExhaustive({
    AssistantMessage: (item): Blob | null => ({ source: "reply", text: item.text }),
    UserMessage: (item) => ({ source: "steer", text: item.text }),
    Reasoning: () => null,
    CommandExecution: (item) => ({ source: "command", text: `$ ${item.command}\n${item.output}` }),
    FileChange: (item) => ({
      source: "files",
      text: item.changes.map((change) => `${change.kind} ${change.path}`).join("\n"),
    }),
    ToolCall: (item) =>
      HISTORY_TOOL.test(item.name)
        ? null
        : {
            source: `tool ${item.name}`,
            text: `${item.name} ${JSON.stringify(item.input) ?? ""}\n${item.output === null ? "" : JSON.stringify(item.output)}`,
          },
    Plan: (item) => ({ source: "plan", text: item.steps.map((step) => step.text).join("\n") }),
    Error: (item) => ({ source: "error", text: item.message }),
  })
);

const termsOf = (query: string) =>
  query
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== "");

/** Where the first term starts when the text holds every term; -1 otherwise. */
const matchAt = (text: string, terms: ReadonlyArray<string>) => {
  const lower = text.toLowerCase();

  return terms.every((term) => lower.includes(term)) ? lower.indexOf(terms[0] ?? "") : -1;
};

const snippet = (text: string, at: number) => {
  const start = Math.max(0, at - SNIPPET_BEFORE);
  const end = Math.min(text.length, at + SNIPPET_AFTER);
  const body = text.slice(start, end).replace(/\s+/g, " ").trim();

  return `${start > 0 ? "…" : ""}${body}${end < text.length ? "…" : ""}`;
};

export interface HistoryHit {
  readonly session: AgentSession;
  /** One-based, as transcripts number Turns. */
  readonly turn: number;
  readonly at: string;
  readonly source: string;
  readonly snippet: string;
}

const turnHits = (
  session: AgentSession,
  turn: Turn,
  items: ReadonlyArray<TurnItem>,
  terms: ReadonlyArray<string>
) => {
  const blobs = [
    { source: "prompt", text: turn.prompt },
    ...items.flatMap((item) => itemBlob(item) ?? []),
  ];

  return blobs.flatMap((blob): ReadonlyArray<HistoryHit> => {
    const at = matchAt(blob.text, terms);

    if (at < 0) return [];

    return [
      {
        session,
        turn: turn.index + 1,
        at: turn.startedAt,
        source: blob.source,
        snippet: snippet(blob.text, at),
      },
    ];
  });
};

const byRecent = (a: AgentSession, b: AgentSession) => b.updatedAt.localeCompare(a.updatedAt);

/** Who reads, and what its place in running paired Sweeps keeps from it. */
interface Reader {
  readonly session: AgentSession;
  readonly visibility: PairingVisibility;
  /** Whose Turns it may not read; a non-pair still lists those sessions with their state. */
  readonly holds: TranscriptHold;
  readonly privacy: SessionReadAccess;
}

/** The session as the reader is shown it: a held one under no title its Turns gave it (V-403). */
const shownTo = (reader: Reader, session: AgentSession) => {
  const reviews = reader.holds(session.id);

  return reviews === null ? session : withoutWords(session, reviews);
};

/** The sessions a scope covers that the reader may read, most recently updated first. */
const inScope = (model: ReadModel, reader: Reader, scope: Exclude<HistoryScope, "session">) =>
  [...model.sessions.values()]
    .flatMap(({ session }) =>
      (scope === "host" || session.workspaceId === reader.session.workspaceId) &&
      !reader.privacy.hides(session.id) &&
      !reader.visibility.hidesSession(session.id)
        ? [shownTo(reader, session)]
        : []
    )
    .sort(byRecent);

/** The session, unless a running pair's work could be read from it. */
const readable = (reader: Reader, session: AgentSession, reference: string) => {
  const review = reader.holds(session.id);

  return review === null
    ? Effect.succeed(session)
    : Effect.fail(new Unresolved({ outcome: HistoryOutcome.Withheld({ reference, review }) }));
};

/** An id without its `session_`/`ses_` kind, so a prefix compares where ids differ. */
const bareId = (id: string) => id.replace(/^(?:session_|ses_)/, "");

/**
 * The sessions a prefix or a title names: the id prefix first, then the exact title as `reader`
 * is shown it. A held session's own title answers as an unknown one does (V-522).
 */
const named = (reader: Reader, sessions: ReadonlyArray<AgentSession>, reference: string) => {
  const lower = reference.toLowerCase();
  const prefix = bareId(reference);

  const prefixed =
    prefix.length >= PREFIX_MINIMUM
      ? sessions.filter((session) => bareId(session.id).startsWith(prefix))
      : [];

  return prefixed.length > 0
    ? prefixed
    : sessions.filter(
        (session) =>
          !reader.visibility.hidesSession(session.id) &&
          shownTo(reader, session).title.toLowerCase() === lower
      );
};

/**
 * An exact id, then a unique id prefix, then a unique exact title (case-insensitive), among the
 * sessions the reader may read: one held from it is no candidate, and is never listed.
 */
const resolveSession = (model: ReadModel, reader: Reader, reference: string | null) => {
  if (reference === null) return Effect.succeed(reader.session);

  const sessions = [...model.sessions.values()].flatMap(({ session }) =>
    reader.privacy.hides(session.id) ? [] : [session]
  );

  const exact = sessions.find((session) => session.id === reference);

  if (exact !== undefined) return readable(reader, exact, reference);

  const every = named(reader, sessions, reference);
  const matches = every.filter((session) => reader.holds(session.id) === null);
  const [only] = matches;

  if (matches.length === 1 && only !== undefined) return Effect.succeed(only);

  // Only held sessions carry the name: say why, without saying which or how many.
  const [heldOne] = every;

  if (matches.length === 0 && heldOne !== undefined) return readable(reader, heldOne, reference);

  return Effect.fail(
    new Unresolved({
      outcome:
        matches.length === 0
          ? HistoryOutcome.NotFound({ reference })
          : HistoryOutcome.Ambiguous({ reference, candidates: matches.sort(byRecent) }),
    })
  );
};

export const sessionLine = (session: AgentSession, caller: SessionId) =>
  [
    `- ${session.id}`,
    `"${session.title || "Untitled"}"`,
    session.harness,
    session.state,
    `${session.turnCount} Turns`,
    `updated ${session.updatedAt}`,
    ...(session.id === caller ? ["(this session)"] : []),
  ].join(" · ");

interface Scan {
  readonly hits: Array<HistoryHit>;
  turns: number;
  sessions: number;
}

/** Pages one session's Turns newest first, until the hits or the Turn budget run out. */
const scanSession = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  session: AgentSession,
  terms: ReadonlyArray<string>,
  limit: number,
  scan: Scan
) {
  scan.sessions += 1;
  let before: number | null = null;

  while (scan.hits.length < limit && scan.turns < SEARCH_TURN_BUDGET) {
    const page: ReadonlyArray<Turn> = yield* store.readTurns({
      sessionId: session.id,
      beforeIndex: before,
      limit: Math.min(PAGE_TURNS, SEARCH_TURN_BUDGET - scan.turns),
    });

    if (page.length === 0) return;

    const sequence = (yield* store.model).sequence;
    const items = yield* store.readTurnItems({ turnIds: page.map((t) => t.id), upTo: sequence });

    for (const turn of [...page].reverse()) {
      scan.hits.push(...turnHits(session, turn, items.get(turn.id) ?? [], terms));
    }

    scan.turns += page.length;
    before = page[0]?.index ?? 0;
    yield* Effect.yieldNow;
  }
});

const hitLine = (hit: HistoryHit, scope: HistoryScope) => {
  const where = scope === "session" ? "" : `${hit.session.id} "${hit.session.title}" · `;

  return `- ${where}Turn ${hit.turn} · ${hit.at} · ${hit.source}: ${hit.snippet}`;
};

const searchText = (options: SearchOptions, scan: Scan, held: ReadonlyArray<string>) => {
  const hits = scan.hits.slice(0, options.limit);
  const stopped = scan.turns >= SEARCH_TURN_BUDGET;

  const summary = `${hits.length === 0 ? "No matches" : `${hits.length} matches`} for "${options.query}" in ${scan.turns} Turns of ${scan.sessions} sessions, newest first.`;

  return [
    summary,
    ...hits.map((hit) => hitLine(hit, options.scope)),
    ...(stopped
      ? [
          `Stopped after ${SEARCH_TURN_BUDGET} Turns; older ones weren't searched. Narrow with session or more words.`,
        ]
      : []),
    ...(held.length === 0
      ? []
      : [
          `${held.length} sessions of running paired Sweeps weren't searched; their Turns open when ${[...new Set(held)].join(", ")} settles.`,
        ]),
  ].join("\n");
};

const search = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  reader: Reader,
  options: SearchOptions
) {
  const model = yield* store.model;

  const covered =
    options.scope === "session"
      ? [yield* resolveSession(model, reader, options.session)]
      : inScope(model, reader, options.scope);

  const held = covered.flatMap((session) => reader.holds(session.id) ?? []);
  const targets = covered.filter((session) => reader.holds(session.id) === null);

  const terms = termsOf(options.query);
  const scan: Scan = { hits: [], turns: 0, sessions: 0 };

  for (const session of targets) {
    if (scan.hits.length >= options.limit || scan.turns >= SEARCH_TURN_BUDGET) break;
    yield* scanSession(store, session, terms, options.limit, scan);
  }

  for (const hit of scan.hits.slice(0, options.limit)) reader.privacy.copies(hit.session.id);

  return HistoryOutcome.Text({ text: searchText(options, scan, held) });
});

const list = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  reader: Reader,
  options: ListOptions
) {
  const model = yield* store.model;
  const terms = termsOf(options.query ?? "");
  const caller = reader.session;

  const sessions = inScope(model, reader, options.scope).filter(
    (session) => session.subagent === undefined && matchAt(session.title, terms) >= 0
  );

  const shown = sessions.slice(0, options.limit);

  const lines = shown.map((session) => {
    const line = sessionLine(session, caller.id);
    const workspace = model.workspaces.get(session.workspaceId)?.name;

    return options.scope === "host" && workspace !== undefined ? `${line} · ${workspace}` : line;
  });

  return HistoryOutcome.Text({
    text: [
      `${sessions.length} sessions${sessions.length > shown.length ? `, the ${shown.length} most recent shown` : ""}:`,
      ...lines,
    ].join("\n"),
  });
});

/** The sessions holding Turn `turnId` the reader may read: its own first, then any on this Host. */
const sessionsWithTurn = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  reader: Reader,
  turnId: TurnId
) {
  const caller = reader.session;

  if ((yield* store.readTurn({ sessionId: caller.id, turnId })) !== null) return [caller];

  const model = yield* store.model;

  const ids = yield* store.readTurnIds(
    [...model.sessions.keys()].filter(
      (id) => !reader.privacy.hides(id) && reader.holds(id) === null
    )
  );

  return [...ids].flatMap(([sessionId, turnIds]) => {
    const session = model.sessions.get(sessionId)?.session;

    return session !== undefined && turnIds.includes(turnId) ? [session] : [];
  });
});

/** The session and one-based Turn number of Turn `reference`, or why it didn't resolve. */
const locateTurn = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  reader: Reader,
  session: string | null,
  reference: string
) {
  const turnId = TurnId.make(reference);

  const holders =
    session === null
      ? yield* sessionsWithTurn(store, reader, turnId)
      : [yield* resolveSession(yield* store.model, reader, session)];

  const [only] = holders;

  if (holders.length > 1) {
    const candidates = holders.sort(byRecent);

    return yield* new Unresolved({
      outcome: HistoryOutcome.Ambiguous({ reference, candidates }),
    });
  }

  const turn = only === undefined ? null : yield* store.readTurn({ sessionId: only.id, turnId });

  if (only === undefined || turn === null)
    return yield* new Unresolved({ outcome: HistoryOutcome.NotFound({ reference }) });

  return { session: only, number: turn.index + 1 };
});

const readFinalReply = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  reader: Reader,
  session: SessionId,
  turn: TurnId,
  offset: number
) {
  const { sequence } = yield* store.model;
  const items = yield* store.readTurnItems({ turnIds: [turn], upTo: sequence });
  const reply = items.get(turn)?.findLast(TurnItem.guards.AssistantMessage)?.text.trim() ?? "";

  if (offset < reply.length) reader.privacy.copies(session);

  return HistoryOutcome.Text({ text: replyPage(session, turn, reply, offset) });
});

const read = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  reader: Reader,
  options: ReadOptions
) {
  const turn =
    options.turn == null ? null : yield* locateTurn(store, reader, options.session, options.turn);

  const session =
    turn?.session ?? (yield* resolveSession(yield* store.model, reader, options.session));

  if (turn !== null && options.turn != null && options.replyOffset !== undefined)
    return yield* readFinalReply(
      store,
      reader,
      session.id,
      TurnId.make(options.turn),
      options.replyOffset
    );

  const transcript = yield* readTranscript(store, session.id, {
    turns: options.turns,
    since: turn?.number ?? options.since,
  });

  if (transcript === null) return HistoryOutcome.NotFound({ reference: session.id });

  if (transcript.hasContent) reader.privacy.copies(session.id);

  const paging =
    turn === null
      ? []
      : [
          `Turn ${options.turn} is Turn ${turn.number} of ${session.turnCount}; page around it with session ${session.id} and since.`,
        ];

  return HistoryOutcome.Text({
    text: [`Session ${session.id}`, ...paging, transcript.text].join("\n"),
  });
});

const asCaller =
  <O>(
    store: EventStore["Service"],
    run: (
      store: EventStore["Service"],
      reader: Reader,
      options: O
    ) => Effect.Effect<HistoryOutcome, ServiceError | Unresolved>
  ) =>
  (callerId: SessionId, options: O): Effect.Effect<HistoryOutcome, ServiceError> =>
    Effect.gen(function* () {
      const model = yield* store.model;
      const session = model.sessions.get(callerId)?.session;

      if (session === undefined) return HistoryOutcome.NoCaller();

      // A pair's worker of running paired Sweeps reads its own pair's sessions only (ENG-1102).
      const visibility = pairingVisibility(model, callerId);
      const holds = transcriptHold(model, visibility, callerId);

      return yield* readWithSessionPrivacy(store, callerId, (privacy) =>
        run(store, { session, visibility, holds, privacy }, options).pipe(
          Effect.catchTag("Unresolved", (error) => Effect.succeed(error.outcome))
        )
      );
    });

export const history = (store: EventStore["Service"]) => ({
  listSessions: asCaller(store, list),
  searchHistory: asCaller(store, search),
  readHistory: asCaller(store, read),
});
