/** V-403 (ENG-1643, ADR 0146): no agent reads a running pair's Turns; all still see its state. */
import { describe, expect, test } from "bun:test";
import {
  AgentSession,
  Attempt,
  BackgroundTask,
  Command,
  Constellation,
  DomainEvent,
  EventEnvelope,
  HostStreamItem,
  NotGranted,
  Sequence,
  SessionId,
  SessionSummary,
  TurnId,
  WorktreeSetupRun,
} from "@polaris/protocol";
import { Effect, Predicate, Schema } from "effect";
import { CID, LEAD } from "../../engine/constellation.testing.ts";
import { loadPairConfinement, pairConfinementRefusal } from "../../engine/pairConfinement.ts";
import type { ReadModel } from "../../store/model.ts";
import { EventStore } from "../../store/EventStore.ts";
import { session } from "../delivery/testing.ts";
import { confinedHostItem, feedAccess } from "./feeds.ts";
import { loopedReview } from "./loop.testing.ts";
import { attemptData, graphData } from "../data.ts";
import { graphsOf, ONE, SR1, SR2, sweepingEvents, TWO } from "./testing.ts";
import { transcriptHold } from "./transcripts.ts";
import { pairingVisibility } from "./visibility.ts";

const STRANGER = SessionId.make("stranger");

const FORK = SessionId.make("fork-of-two");

const CHILD = SessionId.make("subagent-of-two");

const ORPHAN = SessionId.make("orphan");

const sessionWith = (id: SessionId, fields: Partial<typeof AgentSession.Encoded>) =>
  Schema.decodeSync(AgentSession)({ ...Schema.encodeSync(AgentSession)(session(id)), ...fields });

const child = (id: SessionId, parent: string) =>
  sessionWith(id, {
    subagent: { parentSessionId: parent, parentTurnId: "t", name: id, background: false },
  });

const everySession = [
  ...[LEAD, ONE, TWO, STRANGER].map((id) => session(id)),
  sessionWith(FORK, { parentSessionId: TWO, forkedFromTurnId: "t" }),
  child(CHILD, TWO),
  child(ORPHAN, "gone"),
].map((one) => DomainEvent.cases.SessionCreated.make({ session: one }));

const modelAt = (events: ReadonlyArray<DomainEvent>): Promise<ReadModel> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;

      yield* store.commit({
        commandId: null,
        decide: () => Effect.succeed([...everySession, ...events]),
      });

      return yield* store.model;
    }).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  );

const heldFrom = (model: ReadModel, caller: SessionId) => {
  const holds = transcriptHold(model, pairingVisibility(model, caller), caller);

  return [LEAD, ONE, TWO, STRANGER, FORK, CHILD, ORPHAN].filter((id) => holds(id) !== null);
};

describe("whose Turns an agent may not read", () => {
  test("the Lead and a stranger: the pairs, their Forks and Subagents, and any chain that can't be followed", async () => {
    const model = await modelAt(sweepingEvents());

    expect(heldFrom(model, LEAD)).toEqual([ONE, TWO, FORK, CHILD, ORPHAN]);
    expect(heldFrom(model, STRANGER)).toEqual([ONE, TWO, FORK, CHILD, ORPHAN]);
    // A pair keeps its own, narrower rule.
    expect(heldFrom(model, ONE)).toEqual([LEAD, TWO, STRANGER, FORK, CHILD, ORPHAN]);
  });

  test("nothing before the pairs start and nothing once the Round settles", async () => {
    const { events, firstDispatch } = loopedReview(2);
    const settled = events.findLastIndex(Predicate.isTagged("LoopRoundStarted"));

    expect(settled).toBeGreaterThan(firstDispatch);

    expect(heldFrom(await modelAt([]), LEAD)).toEqual([]);
    expect(heldFrom(await modelAt(events.slice(0, settled)), LEAD)).toEqual([]);
  });

  test("a session that worked only a published Round stays readable while the next one runs", async () => {
    const model = await modelAt(loopedReview(2).events);
    const record = [...model.constellations.values()][0]!;

    const rounds = record.graph.attempts
      .filter((attempt) => attempt.taskId === SR1 || attempt.taskId === SR2)
      .map((attempt) => `${attempt.sessionId} ${attempt.round}`);

    expect(rounds).toEqual([`${ONE} 1`, `${TWO} 1`, `${ONE} 2`, `${TWO} 2`]);

    const earlier = SessionId.make("round-one-only");

    const graph = new Constellation({
      ...graphData(record.graph),
      attempts: record.graph.attempts.map((attempt) =>
        attempt.sessionId === TWO && attempt.round === 1
          ? new Attempt({ ...attemptData(attempt), sessionId: earlier })
          : attempt
      ),
    });

    const constellations = graphsOf({ ...record, graph });

    const holds = transcriptHold(
      { constellations, sessions: model.sessions },
      pairingVisibility(constellations, LEAD),
      LEAD
    );

    expect([holds(TWO), holds(earlier)]).toEqual(["SR", null]);
  });
});

describe("the Host feed of an agent that is no pair", () => {
  const SECRET = "SQL injection in src/secret.ts";

  const feedOf = async (caller: SessionId, items: ReadonlyArray<HostStreamItem>) => {
    const access = feedAccess({ kind: "agentSession", sessionId: caller })(
      await modelAt(sweepingEvents())
    );

    return items.flatMap((item) => confinedHostItem(item, access) ?? []);
  };

  const hostEvent = (event: DomainEvent) =>
    HostStreamItem.cases.Event.make({
      envelope: new EventEnvelope({
        sequence: Sequence.make(1),
        occurredAt: "2026-12-04T10:00:00.000Z",
        commandId: null,
        event,
      }),
    });

  const event = (sessionId: SessionId, says: "state" | "words") =>
    hostEvent(
      says === "state"
        ? DomainEvent.cases.SessionStateChanged.make({ sessionId, state: "limited", reason: null })
        : DomainEvent.cases.SessionRenamed.make({ sessionId, title: SECRET })
    );

  test("passes a pair's state and drops its words", async () => {
    const items = [event(TWO, "state"), event(TWO, "words"), event(STRANGER, "words")];

    expect(await feedOf(LEAD, items)).toEqual([items[0]!, items[2]!]);
  });

  test("a pair's failure passes without the Harness's text", async () => {
    const failed = (reason: string | null) =>
      hostEvent(
        DomainEvent.cases.SessionStateChanged.make({ sessionId: TWO, state: "failed", reason })
      );

    expect(await feedOf(LEAD, [failed(SECRET)])).toEqual([failed(null)]);
  });

  test("a pair's background work passes by kind, without its description", async () => {
    const tasks = (description: string) => [
      new BackgroundTask({ id: "b1", kind: "command", description }),
    ];

    const changed = (description: string) =>
      hostEvent(
        DomainEvent.cases.SessionBackgroundTasksChanged.make({
          sessionId: TWO,
          tasks: tasks(description),
        })
      );

    const created = (description: string) =>
      hostEvent(
        DomainEvent.cases.SessionCreated.make({
          session: sessionWith(TWO, {
            title: "Paired Sweep for SR",
            backgroundTasks: tasks(description),
          }),
        })
      );

    expect(await feedOf(LEAD, [changed(SECRET), created(SECRET)])).toEqual([
      changed(""),
      created(""),
    ]);
  });

  describe("a pair's worktree setup (V-519)", () => {
    const setup = (text: string, fingerprint: string | null) =>
      new WorktreeSetupRun({
        id: "setup-1",
        constellationId: CID,
        taskId: SR2,
        command: text,
        cwd: text,
        fingerprint,
        status: "failed",
        output: text,
        exitCode: 7,
        startedAt: "2026-12-04T10:00:00.000Z",
        endedAt: "2026-12-04T10:00:01.000Z",
      });

    const held = sessionWith(TWO, {
      harnessCursor: SECRET,
      worktreeSetup: Schema.encodeSync(WorktreeSetupRun)(setup(SECRET, SECRET)),
      subagent: { parentSessionId: ONE, parentTurnId: "t", name: SECRET, background: false },
    });

    test("a live run passes by its state only", async () => {
      const changed = (run: WorktreeSetupRun) =>
        hostEvent(DomainEvent.cases.SessionSetupChanged.make({ sessionId: TWO, setup: run }));

      expect(await feedOf(LEAD, [changed(setup(SECRET, SECRET))])).toEqual([
        changed(setup("", null)),
      ]);
    });

    test("so does the run on a created session and on a snapshot's row", async () => {
      const items = await feedOf(LEAD, [
        hostEvent(DomainEvent.cases.SessionCreated.make({ session: held })),
        HostStreamItem.cases.Snapshot.make({
          sequence: Sequence.make(1),
          workspaces: [],
          worktrees: [],
          sessions: [
            new SessionSummary({
              session: held,
              pendingApprovals: [],
              lastTurnPreview: null,
              subagents: [],
            }),
          ],
        }),
      ]);

      expect(items).toHaveLength(2);

      for (const item of items) {
        expect(JSON.stringify(item)).not.toContain(SECRET);
        expect(JSON.stringify(item)).toContain('"exitCode":7');
      }
    });
  });

  test("a snapshot keeps the pair's row and state without its reply or Approvals", async () => {
    const row = (id: SessionId) =>
      new SessionSummary({
        session: sessionWith(id, {
          state: "limited",
          title: SECRET,
          lastError: SECRET,
          lastReplyPreview: SECRET,
          backgroundTasks: [{ id: "b1", kind: "command", description: SECRET }],
          suggestedReply: { turnId: "t", text: SECRET, source: "harness" },
        }),
        pendingApprovals: [],
        lastTurnPreview: SECRET,
        subagents: [],
      });

    const [item] = await feedOf(LEAD, [
      HostStreamItem.cases.Snapshot.make({
        sequence: Sequence.make(1),
        workspaces: [],
        worktrees: [],
        sessions: [row(TWO), row(STRANGER)],
      }),
    ]);

    const sessions = Predicate.isTagged(item!, "Snapshot") ? item.sessions : [];

    expect(sessions.map((one) => [one.session.id, one.session.state])).toEqual([
      [TWO, "limited"],
      [STRANGER, "limited"],
    ]);
    expect(JSON.stringify(sessions[0])).not.toContain(SECRET);
    expect(sessions[1]).toEqual(row(STRANGER));
  });
});

test("the Lead can't fork a running pair to read it, but can still message or stop it", async () => {
  const model = await modelAt(sweepingEvents());
  const confinement = await Effect.runPromise(loadPairConfinement);

  const refused = (command: Command) => pairConfinementRefusal(model, LEAD, command, confinement);

  const fork = (from: SessionId) =>
    Command.cases.ForkSession.make({
      sessionId: SessionId.make("copy"),
      fromSessionId: from,
      fromTurnId: TurnId.make("t"),
      harness: "codex",
      model: null,
      effort: null,
    });

  expect(refused(fork(TWO))).toBeInstanceOf(NotGranted);
  expect(refused(fork(TWO))).toMatchObject({
    reason:
      "That session sweeps for SR: no agent can fork it or open its changes until SR settles.",
  });
  expect(refused(fork(STRANGER))).toBeNull();
  expect(
    refused(Command.cases.SendTurn.make({ sessionId: TWO, prompt: "hi", attachments: [] }))
  ).toBeNull();
  expect(refused(Command.cases.Interrupt.make({ sessionId: TWO }))).toBeNull();
});
