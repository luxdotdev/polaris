import { expect, test } from "bun:test";
import {
  Actor,
  AgentSession,
  AttemptId,
  Command,
  CommandId,
  Attempt,
  Constellation,
  Turn,
  DomainEvent,
  FeedbackBatch,
  type Grant,
  HostId,
  PairingId,
  PersonId,
  ScheduleId,
  SessionId,
  SetConstellationStateAction,
  ShareId,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Predicate, Struct } from "effect";
import { session, WORKER } from "../constellation/delivery/testing.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import { emptyModel, foldSession } from "../store/model.ts";
import { A, apply, AT, C, CID, ctx, dispatched, LEAD } from "./constellation.testing.ts";
import { decide, type DecideContext } from "./decider.ts";
import { pausedInputRefusal } from "./sessionBoundary.ts";
import { decideSession, type SessionInput } from "./session.ts";
import { newTurn } from "../constellation/delivery/turns.ts";

const states = SetConstellationStateAction.cases;

const setState = (action: SetConstellationStateAction) =>
  C.SetState.make({ constellationId: CID, action });

const lead = ctx({ binding: { kind: "session", sessionId: LEAD } });

const running = dispatched();

const byOwner = apply(running, setState(states.Pause.make({})));

const byLead = apply(running, setState(states.Pause.make({})), lead);

const people = {
  Teammate: Actor.cases.Teammate.make({
    shareId: ShareId.make("share-ana"),
    personId: PersonId.make("person-ana"),
    name: "Ana",
  }),
  Extension: Actor.cases.Extension.make({ pairingId: PairingId.make("p1"), name: "Raycast" }),
  Schedule: Actor.cases.Schedule.make({ scheduleId: ScheduleId.make("nightly"), scheduledFor: AT }),
};

const OWNER = Actor.cases.Client.make({});

const TURN_GRANT: Grant = ["read", "comment", "approve", "turn"];

/** The worker's session after `inputs`: Idle, Working, or with a Turn queued behind an Interrupt. */
const worker = (inputs: ReadonlyArray<SessionInput>) => {
  const idle = session(WORKER);

  let record = foldSession(
    WORKER,
    undefined,
    [DomainEvent.cases.SessionCreated.make({ session: idle })],
    AT
  )!;

  for (const input of inputs)
    record = foldSession(WORKER, record, decideSession(record, input).events, AT)!;

  return record;
};

const turnOf = (id: string, prompt: string) =>
  Turn.make(Struct.assign(newTurn(session(WORKER), prompt, AT), { id: TurnId.make(id) }));

const turn = turnOf("t1", "Build A");

const begun: ReadonlyArray<SessionInput> = [
  { type: "turn.send", turn },
  { type: "harness.opened" },
];

const ended = (status: "interrupted" | "failed"): SessionInput => ({
  type: "harness.turnEnded",
  turnId: turn.id,
  status,
  error: status === "failed" ? "the Turn failed" : null,
  checkpoint: null,
  at: AT,
});

const queued: SessionInput = {
  type: "turn.send",
  turn: turnOf("t2", "queued"),
  queue: true,
};

const SENDS = {
  SendTurn: [Command.cases.SendTurn.make({ sessionId: WORKER, prompt: "go", attachments: [] }), []],
  RunShellCommand: [Command.cases.RunShellCommand.make({ sessionId: WORKER, command: "ls" }), []],
  SendFeedback: [
    Command.cases.SendFeedback.make({
      sessionId: WORKER,
      feedback: new FeedbackBatch({ message: "Fix it", comments: [] }),
      attachments: [],
    }),
    [],
  ],
  CompactSession: [
    Command.cases.CompactSession.make({ sessionId: WORKER }),
    [...begun, ended("interrupted")],
  ],
  Continue: [Command.cases.Continue.make({ sessionId: WORKER }), [...begun, ended("interrupted")]],
  Retry: [Command.cases.Retry.make({ sessionId: WORKER }), [...begun, ended("failed")]],
  Steer: [Command.cases.Steer.make({ sessionId: WORKER, text: "left" }), begun],
  EditQueuedTurn: [
    Command.cases.EditQueuedTurn.make({
      sessionId: WORKER,
      turnId: TurnId.make("t2"),
      prompt: "changed",
    }),
    [...begun, queued],
  ],
  ResumeQueue: [
    Command.cases.ResumeQueue.make({ sessionId: WORKER }),
    [...begun, queued, ended("interrupted")],
  ],
} satisfies Record<string, readonly [Command, ReadonlyArray<SessionInput>]>;

/** What the decider answers: null when it takes the command, or its reason. */
const refusalOf = (
  graph: ConstellationRecord,
  [command, inputs]: readonly [Command, ReadonlyArray<SessionInput>],
  sender: Pick<DecideContext, "actor" | "agentSessionId">,
  extra: Partial<DecideContext> = {}
) => {
  const model = {
    ...emptyModel,
    sessions: new Map([[WORKER, worker(inputs)]]),
    constellations: new Map([[CID, graph]]),
  };

  return decide(model, command, {
    commandId: CommandId.make("send"),
    now: AT,
    deviceLabel: "Laptop",
    shared: true,
    extensionGrant: Predicate.isTagged(sender.actor, "Client") ? null : TURN_GRANT,
    shareRole: Predicate.isTagged(sender.actor, "Teammate") ? "contributor" : null,
    newTurnId: TurnId.make("new"),
    newWorkspaceId: WorkspaceId.make("unused"),
    attachments: [],
    pathProbe: null,
    canSteer: true,
    canRunShellCommand: true,
    canCompact: true,
    canSwitchModel: false,
    canStopBackground: false,
    canBackgroundCommand: false,
    runningCommands: [],
    namedTurn: null,
    judgedSummary: null,
    ...sender,
    ...extra,
  }).pipe(
    Effect.match({ onSuccess: () => null, onFailure: (e) => ("reason" in e ? e.reason : e._tag) }),
    Effect.runSync
  );
};

const HELD = 'Constellation "Build" is paused: only the owner can send its workers input';

const agent = (sessionId: SessionId) => ({ actor: OWNER, agentSessionId: sessionId });

test.each(Object.entries(SENDS))(
  "%s into a worker the owner paused is the owner's alone",
  (_name, send) => {
    for (const actor of Object.values(people)) {
      expect(refusalOf(byOwner, send, { actor })).toContain(HELD);
      expect(refusalOf(running, send, { actor }) ?? "").not.toContain(HELD);
    }

    expect(refusalOf(byOwner, send, agent(LEAD))).toContain(HELD);
    expect(refusalOf(byOwner, send, { actor: OWNER })).toBeNull();
  }
);

test("a Lead's own pause still lets agents reach its workers, and no Teammate", () => {
  expect(refusalOf(byLead, SENDS.SendTurn, agent(LEAD))).toBeNull();
  expect(refusalOf(byLead, SENDS.SendTurn, { actor: people.Teammate })).toContain(HELD);
});

const model = (record: ConstellationRecord | null, own = false) => {
  const base = worker([]);

  const provisioned = AgentSession.make(
    Struct.assign(base.session, {
      worker: { constellationId: CID, taskId: A, attemptId: AttemptId.make("a1") },
    })
  );

  return {
    ...emptyModel,
    sessions: new Map([[WORKER, own ? { ...base, session: provisioned } : base]]),
    constellations: new Map(record === null ? [] : [[CID, record]]),
  };
};

/** `graph` with every Attempt patched, as another revision or another Host's copy of it. */
const changed = (
  graph: Constellation,
  attempt: Partial<Pick<Attempt, "id" | "state">>,
  patch: Partial<Pick<Constellation, "hostId" | "revision">> = {}
) =>
  Constellation.make(
    Struct.assign(graph, {
      hostId: patch.hostId ?? graph.hostId,
      revision: patch.revision ?? graph.revision,
      attempts: graph.attempts.map((a) =>
        Attempt.make(Struct.assign(a, { id: attempt.id ?? a.id, state: attempt.state ?? a.state }))
      ),
    })
  );

test("a session reused for an Attempt is free once it settles; a provisioned worker is not", () => {
  const record = { ...byOwner, graph: changed(byOwner.graph, { state: "accepted" }) };
  const ana = { actor: people.Teammate };

  expect(pausedInputRefusal(model(record), WORKER, ana)).toBeNull();
  expect(pausedInputRefusal(model(record, true), WORKER, ana)).toContain(HELD);

  const mirror = changed(record.graph, {}, { hostId: HostId.make("owner") });
  expect(pausedInputRefusal(model(null), WORKER, ana, [mirror])).toBeNull();
  expect(pausedInputRefusal(model(null, true), WORKER, ana, [mirror])).toContain(HELD);
  expect(pausedInputRefusal(model(byOwner), SessionId.make("other"), ana)).toBeNull();
});

test("a worker Host follows its owner's newest mirror", () => {
  const mirror = (graph: Constellation, revision: number, attempt: string) =>
    changed(graph, { id: AttemptId.make(attempt) }, { hostId: HostId.make("owner"), revision });

  const ana = { actor: people.Teammate };
  const paused = mirror(byOwner.graph, 2, "a1");

  const check = (mirrors: ReadonlyArray<Constellation>) =>
    pausedInputRefusal(model(null), WORKER, ana, mirrors);

  expect(check([mirror(running.graph, 1, "a0"), paused])).toContain(HELD);
  expect(check([paused, mirror(running.graph, 3, "a2")])).toBeNull();
  expect(pausedInputRefusal(model(null), WORKER, { actor: OWNER }, [paused])).toBeNull();
});
