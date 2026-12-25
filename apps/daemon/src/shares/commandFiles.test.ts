/**
 * The files a shell command saw change, as a Teammate reads them (ADR 0153): the Daemon records
 * them whoever wrote them, so they stay out while another Agent Session shared the checkout.
 */
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  AgentSession,
  DomainEvent,
  filePatch,
  PersonId,
  SessionId,
  Subagent,
  SubagentId,
  Turn,
  type TurnDetail,
  TurnId,
  TurnItem,
  WorkspaceId,
} from "@polaris/protocol";
import { RelayAddress } from "@polaris/protocol/relay";
import { Effect, Predicate, Stream, Struct } from "effect";
import { Rpc } from "effect/rpc";
import { session } from "../constellation/delivery/testing.ts";
import { Engine } from "../engine/Engine.ts";
import { ClientCapabilities, sessionFeed, turnPage } from "../engine/rpc.ts";
import { engineLayer, makeFakes, tempDir } from "../engine/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { ConnectionTeammate } from "./connection.ts";

const MINE = SessionId.make("mine");

const THEIRS = SessionId.make("theirs");

const owner = () => new Rpc.ServerClient(1).annotate(ClientCapabilities, ["session.subagents"]);

const teammate = () =>
  owner().annotate(ConnectionTeammate, {
    issuer: "https://accounts.example",
    personId: PersonId.make("contributor"),
    noiseKey: "C".repeat(43),
    relayAddress: RelayAddress.make("A".repeat(22)),
  });

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();

const turn = (sessionId: SessionId, index: number, from: number, to: number | null) =>
  new Turn({
    id: TurnId.make(`${sessionId}-${index}`),
    sessionId,
    index,
    prompt: "Go",
    attachments: [],
    model: null,
    effort: null,
    status: to === null ? "working" : "completed",
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: at(from),
    endedAt: to === null ? null : at(to),
  });

const started = (one: Turn) => DomainEvent.cases.TurnStarted.make({ turn: one });

const ended = (one: Turn) => DomainEvent.cases.TurnEnded.make({ turn: one });

const ran = (one: Turn, id: string, subagentId: SubagentId | null = null) =>
  DomainEvent.cases.TurnItemCompleted.make({
    sessionId: one.sessionId,
    turnId: one.id,
    subagentId,
    item: TurnItem.cases.CommandExecution.make({
      id,
      startedAt: one.startedAt,
      command: "make",
      cwd: "/repo",
      output: "done",
      exitCode: 0,
      status: "completed",
      changes: [{ path: "/repo/plan.md", kind: "add", patch: filePatch("", "secret plan\n") }],
      moreChanges: 2,
    }),
  });

const commit = (...events: ReadonlyArray<DomainEvent>) =>
  Effect.flatMap(EventStore, (store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

/** Which commands still list their files, by id. */
const listing = (items: ReadonlyArray<TurnItem>) =>
  items.flatMap((item) =>
    TurnItem.guards.CommandExecution(item) &&
    (item.changes !== undefined || item.moreChanges !== undefined)
      ? [item.id]
      : []
  );

const inTurns = (turns: ReadonlyArray<TurnDetail>) =>
  turns.flatMap(({ items, subagents }) =>
    listing([...items, ...subagents.flatMap((one) => one.items)])
  );

/** What `client`'s feed lists at first, what `live` adds to it, and what its history page lists. */
const read = (client: Rpc.ServerClient, live: DomainEvent) =>
  Effect.gen(function* () {
    const engine = yield* Engine;
    const store = yield* EventStore;

    const items = yield* sessionFeed(
      engine,
      client,
      { sessionId: MINE, afterSequence: null, turnLimit: 20 },
      store
    ).pipe(
      Stream.tap((item) => (Predicate.isTagged(item, "Synchronized") ? commit(live) : Effect.void)),
      Stream.takeUntil((item) => Predicate.isTagged(item, "Event")),
      Stream.runCollect
    );

    const page = yield* turnPage(
      engine,
      client,
      { sessionId: MINE, beforeIndex: 10, limit: 10 },
      store
    );

    return {
      first: items.flatMap((item) =>
        Predicate.isTagged(item, "Snapshot") ? inTurns(item.turns) : []
      ),
      live: items.flatMap((item) =>
        Predicate.isTagged(item, "Event") &&
        Predicate.isTagged(item.envelope.event, "TurnItemCompleted")
          ? listing([item.envelope.event.item])
          : []
      ),
      page: inTurns(page.turns),
    };
  });

const run = <A>(body: Effect.Effect<A, unknown, Engine | EventStore>) =>
  Effect.runPromise(
    body.pipe(
      Effect.provide(
        engineLayer({ filename: join(tempDir(), "state.sqlite"), fakes: makeFakes(), drivers: [] })
      ),
      Effect.scoped
    )
  );

const earlier = turn(MINE, 0, 0, 10);

const now = turn(MINE, 1, 20, null);

const helper = SubagentId.make("helper");

/** An ended Turn, whose Subagent ran on, and one still working, each with a command. */
const mine = [
  DomainEvent.cases.SessionCreated.make({ session: session(MINE) }),
  started(turn(MINE, 0, 0, null)),
  ran(earlier, "earlier"),
  DomainEvent.cases.SubagentStarted.make({
    subagent: new Subagent({
      id: helper,
      sessionId: MINE,
      turnId: earlier.id,
      parentItemId: null,
      title: "Helper",
      agent: null,
      model: null,
      status: "working",
      startedAt: at(5),
      endedAt: null,
    }),
  }),
  ended(earlier),
  started(now),
  ran(now, "now"),
  ran(earlier, "late", helper),
];

const theirs = [
  DomainEvent.cases.SessionCreated.make({ session: session(THEIRS) }),
  started(turn(THEIRS, 0, 21, null)),
];

test("a command's files stay out of a Teammate's feed and history while another session was there", async () => {
  const seen = await run(
    Effect.gen(function* () {
      yield* commit(...mine, ...theirs);

      return {
        teammate: yield* read(teammate(), ran(now, "live")),
        owner: yield* read(owner(), ran(now, "live-again")),
      };
    })
  );

  expect(seen.teammate).toEqual({ first: ["earlier"], live: [], page: ["earlier"] });
  expect(seen.owner).toEqual({
    first: ["earlier", "late", "now", "live"],
    live: ["live-again"],
    page: ["earlier", "late", "now", "live", "live-again"],
  });
});

test("a session alone in its checkout shares its commands' files", async () => {
  const seen = await run(Effect.andThen(commit(...mine), () => read(teammate(), ran(now, "live"))));

  expect(seen).toEqual({
    first: ["earlier", "late", "now"],
    live: ["live"],
    page: ["earlier", "late", "now", "live"],
  });
});

test.each([
  ["writes here by its absolute path", "/tmp/plan.md", []],
  ["writes only in its own folder", "/elsewhere/plan.md", ["earlier"]],
])("a session started in another folder that %s", async (_, path, listed) => {
  const away = turn(THEIRS, 0, 1, null);

  const wrote = DomainEvent.cases.TurnItemCompleted.make({
    sessionId: THEIRS,
    turnId: away.id,
    subagentId: null,
    item: TurnItem.cases.FileChange.make({
      id: "wrote",
      startedAt: away.startedAt,
      changes: [{ path, kind: "add" }],
      status: "completed",
    }),
  });

  const seen = await run(
    Effect.andThen(
      commit(
        DomainEvent.cases.SessionCreated.make({ session: session(MINE) }),
        started(turn(MINE, 0, 0, null)),
        ran(earlier, "earlier"),
        DomainEvent.cases.SessionCreated.make({
          session: session(THEIRS, "codex", "/elsewhere"),
        }),
        started(away),
        wrote
      ),
      () => read(teammate(), ran(earlier, "live"))
    )
  );

  expect(seen.first).toEqual(listed);
  expect(seen.live).toEqual(listed.length === 0 ? [] : ["live"]);
});

test("a session whose Workspace was removed since still counts", async () => {
  const workspaceId = WorkspaceId.make("w-removed");
  const other = session(THEIRS);

  const seen = await run(
    Effect.andThen(
      commit(
        ...mine,
        DomainEvent.cases.SessionCreated.make({
          session: new AgentSession({ ...Struct.omit(other, ["workspaceId"]), workspaceId }),
        }),
        started(turn(THEIRS, 0, 21, null)),
        ended(turn(THEIRS, 0, 21, 22)),
        DomainEvent.cases.WorkspaceRemoved.make({ workspaceId })
      ),
      () => read(teammate(), ran(now, "live"))
    )
  );

  expect(seen).toEqual({ first: ["earlier"], live: [], page: ["earlier"] });
});

/** Another session's Turn, over before this session's latest began, and what it `left` at work. */
const lone = (cwd: string, left: ReadonlyArray<DomainEvent>) => [
  DomainEvent.cases.SessionCreated.make({ session: session(THEIRS, "codex", cwd) }),
  started(turn(THEIRS, 0, 11, null)),
  ...left,
  ended(turn(THEIRS, 0, 11, 15)),
];

const theirTurn = turn(THEIRS, 0, 11, 15);

const theirCommand = (id: string, command: string, subagentId: SubagentId | null) =>
  DomainEvent.cases.TurnItemCompleted.make({
    sessionId: THEIRS,
    turnId: theirTurn.id,
    subagentId,
    item: TurnItem.cases.CommandExecution.make({
      id,
      startedAt: at(12),
      command,
      cwd: "/repo",
      output: "",
      exitCode: 0,
      status: "completed",
    }),
  });

const leaving = {
  subagent: [
    DomainEvent.cases.SubagentStarted.make({
      subagent: new Subagent({
        id: SubagentId.make("their-helper"),
        sessionId: THEIRS,
        turnId: theirTurn.id,
        parentItemId: null,
        title: "Helper",
        agent: null,
        model: null,
        status: "working",
        startedAt: at(12),
        endedAt: null,
      }),
    }),
    theirCommand("wrote", "tee /tmp/plan.md", SubagentId.make("their-helper")),
  ],
  background: [theirCommand("left", "(sleep 9; tee /tmp/plan.md) &", null)],
  nothing: [theirCommand("read", "tee /tmp/plan.md", null)],
};

const ROOT = session(MINE).cwd;

test.each([
  ["here", ROOT, "subagent", false],
  ["here", ROOT, "background", false],
  ["here", ROOT, "nothing", true],
  ["in another folder", "/elsewhere", "subagent", false],
  ["in another folder", "/elsewhere", "background", false],
  ["in another folder", "/elsewhere", "nothing", true],
] as const)(
  "a session started %s (%s) whose Turn ended first and left %s at work",
  async (_, cwd, left, listed) => {
    const seen = await run(
      Effect.andThen(
        commit(
          DomainEvent.cases.SessionCreated.make({ session: session(MINE) }),
          started(turn(MINE, 0, 0, null)),
          ran(earlier, "earlier"),
          ended(earlier),
          ...lone(cwd, leaving[left]),
          started(now),
          ran(now, "now")
        ),
        () => read(teammate(), ran(now, "live"))
      )
    );

    expect(seen).toEqual({
      first: listed ? ["earlier", "now"] : ["earlier"],
      live: listed ? ["live"] : [],
      page: listed ? ["earlier", "now", "live"] : ["earlier"],
    });
  }
);

test("a session started in another folder whose earlier Subagent writes here still counts", async () => {
  const before = turn(THEIRS, 0, -5, -2);
  const away = turn(THEIRS, 1, 1, null);
  const agent = SubagentId.make("their-helper");

  const seen = await run(
    Effect.andThen(
      commit(
        DomainEvent.cases.SessionCreated.make({ session: session(MINE) }),
        started(turn(MINE, 0, 0, null)),
        ran(earlier, "earlier"),
        DomainEvent.cases.SessionCreated.make({ session: session(THEIRS, "codex", "/elsewhere") }),
        started(turn(THEIRS, 0, -5, null)),
        DomainEvent.cases.SubagentStarted.make({
          subagent: new Subagent({
            id: agent,
            sessionId: THEIRS,
            turnId: before.id,
            parentItemId: null,
            title: "Helper",
            agent: null,
            model: null,
            status: "working",
            startedAt: at(-4),
            endedAt: null,
          }),
        }),
        ended(before),
        started(away),
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: THEIRS,
          turnId: before.id,
          subagentId: agent,
          item: TurnItem.cases.FileChange.make({
            id: "wrote",
            startedAt: at(3),
            changes: [{ path: "/tmp/plan.md", kind: "add" }],
            status: "completed",
          }),
        })
      ),
      () => read(teammate(), ran(earlier, "live"))
    )
  );

  expect(seen).toEqual({ first: [], live: [], page: [] });
});

test("a session started in another folder, known here, whose Turn ended with a Subagent at work still counts", async () => {
  const before = turn(THEIRS, 0, -5, -2);
  const away = turn(THEIRS, 1, 1, 3);

  const seen = await run(
    Effect.andThen(
      commit(
        DomainEvent.cases.SessionCreated.make({ session: session(MINE) }),
        started(turn(MINE, 0, 0, null)),
        ran(earlier, "earlier"),
        DomainEvent.cases.SessionCreated.make({ session: session(THEIRS, "codex", "/elsewhere") }),
        started(turn(THEIRS, 0, -5, null)),
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: THEIRS,
          turnId: before.id,
          subagentId: null,
          item: TurnItem.cases.FileChange.make({
            id: "wrote",
            startedAt: at(-4),
            changes: [{ path: "/tmp/plan.md", kind: "add" }],
            status: "completed",
          }),
        }),
        ended(before),
        started(turn(THEIRS, 1, 1, null)),
        DomainEvent.cases.SubagentStarted.make({
          subagent: new Subagent({
            id: SubagentId.make("their-helper"),
            sessionId: THEIRS,
            turnId: away.id,
            parentItemId: null,
            title: "Helper",
            agent: null,
            model: null,
            status: "working",
            startedAt: at(2),
            endedAt: null,
          }),
        }),
        ended(away)
      ),
      () => read(teammate(), ran(earlier, "live"))
    )
  );

  expect(seen).toEqual({ first: [], live: [], page: [] });
});
