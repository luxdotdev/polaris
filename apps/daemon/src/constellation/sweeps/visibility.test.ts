import { describe, expect, test } from "bun:test";
import {
  Attempt,
  Claim,
  Constellation,
  type ConstellationCommand,
  ConstellationEvent,
  MessageTarget,
  ConstellationQuestion,
  PlanOperation,
  SessionId,
  Task,
  WorkerPlacement,
} from "@polaris/protocol";
import { decideConstellation } from "../../engine/constellation.ts";
import {
  A,
  apply,
  C,
  CID,
  ctx,
  draft,
  foldDecision,
  HOST,
  LEAD,
  planned,
  task,
} from "../../engine/constellation.testing.ts";
import { type ConstellationRecord, graphEvent } from "../../store/constellation.ts";
import { VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import { agent, draft as flaw, OPUS, Scenario, v } from "../../vulnerabilities/decider.testing.ts";
import { attemptData, graphData, taskData } from "../data.ts";
import { canReadLogbook } from "../logbook/access.ts";
import { statusOutline } from "../status.ts";
import { seenBook } from "./seenBook.ts";
import { seenRecord, withheldEvent, withheldTasks } from "./seenRecord.ts";
import {
  graphsOf,
  NEW,
  ONE,
  review,
  SR,
  SR1,
  SR2,
  sweeping,
  TWO,
  withAccepted,
} from "./testing.ts";
import { pairingVisibility } from "./visibility.ts";

const STRANGER = SessionId.make("someone-else");

const FIRST = agent(ONE, "codex", "gpt-6-sol");

const SECOND = agent(TWO, "claude", "claude-mythos-5-2");

const seenBy = (record: ConstellationRecord, session: SessionId | null) =>
  pairingVisibility(graphsOf(record), session);

/** What `session` may not see of SR's two pairs, as `sibling task, agreement, other session`. */
const hidden = (record: ConstellationRecord, session: SessionId | null) => {
  const visibility = seenBy(record, session);

  return {
    one: visibility.hidesTask(CID, SR1),
    two: visibility.hidesTask(CID, SR2),
    agreement: visibility.hidesAgreement(CID, SR),
    sessions: [ONE, TWO, LEAD, STRANGER].filter((id) => visibility.hidesSession(id)),
  };
};

describe("who the rule applies to", () => {
  test("a pair's worker loses its sibling pair, the agreement and every other session", () => {
    const record = sweeping();

    expect(hidden(record, ONE)).toEqual({
      one: false,
      two: true,
      agreement: true,
      sessions: [TWO, LEAD, STRANGER],
    });
    expect(hidden(record, TWO)).toEqual({
      one: true,
      two: false,
      agreement: true,
      sessions: [ONE, LEAD, STRANGER],
    });
  });

  test.each([
    ["the user", null],
    ["the Lead", LEAD],
    ["a session outside the review", STRANGER],
  ])("%s sees everything", (_who, session) => {
    expect(hidden(sweeping(), session)).toEqual({
      one: false,
      two: false,
      agreement: false,
      sessions: [],
    });
  });

  test("it holds while one pair is still unaccepted, and lifts when the last is accepted", () => {
    const record = sweeping();

    expect(hidden(withAccepted(record, [SR1]), ONE).two).toBe(true);
    expect(hidden(withAccepted(record, [SR1, SR2]), ONE)).toEqual({
      one: false,
      two: false,
      agreement: false,
      sessions: [],
    });
  });

  test("it lifts when the review Task is canceled", () => {
    const record = sweeping();

    const canceled: ConstellationRecord = {
      ...record,
      graph: new Constellation({
        ...graphData(record.graph),
        tasks: record.graph.tasks.map((t) =>
          t.id === SR ? new Task({ ...taskData(t), revision: t.revision, canceled: true }) : t
        ),
      }),
    };

    expect(hidden(record, ONE)).toEqual({
      one: false,
      two: true,
      agreement: true,
      sessions: [TWO, LEAD, STRANGER],
    });
    expect(hidden(canceled, ONE)).toEqual({
      one: false,
      two: false,
      agreement: false,
      sessions: [],
    });
  });
});

/** SR's pairs sweeping after an earlier Sweep recorded V-1: S-1 is from before, S-2 is SR-1's, S-3 SR-2's. */
const book = () => {
  const s = new Scenario();

  s.start(OPUS);
  s.record(OPUS, flaw("Open redirect on sign-in", "medium", "src/api/login.ts"));
  s.finish(OPUS);
  s.graphs = graphsOf(sweeping());
  s.start(FIRST);
  s.start(SECOND);

  return s;
};

const seen = (s: Scenario, session: SessionId | null) =>
  seenBook(pairingVisibility(s.graphs, session), s.book, s.book.sweeps, s.history);

const listOf = (s: Scenario, session: SessionId | null) => ({
  vulnerabilities: [...seen(s, session).vulnerabilities.values()].map(
    (one) =>
      `${one.id} ${one.severity} ${one.status} [${one.credits.map((c) => c.sweepId).join(",")}]`
  ),
  sweeps: [...seen(s, session).sweeps.keys()].map(String),
});

describe("the Vulnerabilities a pair's worker sees", () => {
  test("a record only its sibling pair found, and that pair's Sweep, are not there", () => {
    const s = book();

    s.record(FIRST, flaw("SQL injection in search", "high"));

    expect(listOf(s, TWO)).toEqual({
      vulnerabilities: ["V-1 medium open [S-1]"],
      sweeps: ["S-1", "S-3"],
    });
    expect(listOf(s, ONE)).toEqual({
      vulnerabilities: ["V-1 medium open [S-1]", "V-2 high open [S-2]"],
      sweeps: ["S-1", "S-2"],
    });
    expect(seen(s, LEAD)).toBe(s.book);
  });

  test("a record from before the review stays, without the sibling's credit or Severity", () => {
    const s = book();

    s.record(FIRST, flaw("Open redirect on sign-in", "critical", "src/api/login.ts"), 1);

    expect(s.at(1).severity).toBe("critical");
    expect(listOf(s, TWO).vulnerabilities).toEqual(["V-1 medium open [S-1]"]);
    expect(seen(s, TWO).vulnerabilities.get(v(1))?.title).toBe("Open redirect on sign-in");
  });

  test("one its sibling's Sweep made Fixed is still Open for it to re-check", () => {
    const s = book();

    s.fix(OPUS, 1);
    // A fresh pair of Sweeps started after the fix: SR-1's no longer finds V-1.
    s.finish(FIRST);
    s.finish(SECOND);
    s.start(FIRST);
    s.start(SECOND);
    s.finish(FIRST, [1]);

    expect(s.at(1).status).toBe("fixed");
    expect(listOf(s, TWO).vulnerabilities).toEqual(["V-1 medium open [S-1]"]);
    expect(seen(s, TWO).vulnerabilities.get(v(1))?.fixedBy).toBeNull();
  });

  test("a flaw both found shows the later pair its own credit and Severity, and holds the first pair's text", () => {
    const s = book();

    s.record(FIRST, flaw("SQL injection in search", "critical"));
    s.record(SECOND, flaw("SQL injection in search", "low"));

    const mine = seen(s, TWO).vulnerabilities.get(v(2));

    expect(listOf(s, TWO).vulnerabilities[1]).toBe("V-2 low open [S-3]");
    expect(mine?.title).toBe("Text held until SR settles");
    expect(mine?.description).not.toContain("concatenating");
    // The pair that wrote it reads its own text, and not the other's Severity.
    expect(listOf(s, ONE).vulnerabilities[1]).toBe("V-2 critical open [S-2]");
    expect(seen(s, ONE).vulnerabilities.get(v(2))?.title).toBe("SQL injection in search");
  });

  test("its sibling's fix, session link and dismissal proposal are left off a record both see", () => {
    const s = book();

    s.fix(FIRST, 1);
    s.send(
      FIRST,
      VulnerabilityCommand.Update({
        vulnerabilityId: v(1),
        evidence: null,
        suggestedFix: null,
        fix: null,
        proposeDismissal: { reason: "false-positive", note: "Not reachable." },
        links: [],
      })
    );

    const theirs = seen(s, TWO).vulnerabilities.get(v(1));

    expect(s.at(1).fixes).toHaveLength(1);
    expect(theirs?.fixes).toEqual([]);
    expect(theirs?.proposedDismissal).toBeNull();
    expect(JSON.stringify(theirs?.links)).not.toContain(ONE);
  });

  test("everything is there once the review settles", () => {
    const s = book();

    s.record(FIRST, flaw("SQL injection in search", "high"));
    s.graphs = graphsOf(withAccepted(sweeping(), [SR1, SR2]));

    expect(seen(s, TWO)).toBe(s.book);
  });
});

const CLAIM = new Claim({
  branch: "polaris/SR-1",
  head: "head",
  commits: [],
  receipts: [],
  notDone: [],
  followups: [],
  questions: [],
  outsideArea: [],
  decisions: [],
  summary: "Swept apps/api in S-1: tenant id is taken from the query string.",
});

/** SR-1 has asked a question and claimed; SR-2 is still sweeping. */
const claimed = () => {
  const asked = apply(
    sweeping(),
    C.WorkerAsk.make({
      constellationId: CID,
      attemptId: draft(SR1, "w1").id,
      question: new ConstellationQuestion({
        id: "tenants",
        to: "lead",
        text: "Is the tenant id in the query string a known risk?",
        blocking: false,
      }),
    }),
    ctx({ binding: { kind: "session", sessionId: ONE } })
  );

  return apply(
    asked,
    C.WorkerClaim.make({ constellationId: CID, attemptId: draft(SR1, "w1").id, claim: CLAIM }),
    ctx({
      binding: { kind: "session", sessionId: ONE },
      claimProbe: { dirtyPaths: [], branch: CLAIM.branch, head: CLAIM.head },
    })
  );
};

const statusFor = (record: ConstellationRecord, session: SessionId) => {
  const visibility = seenBy(record, session);

  return statusOutline(seenRecord(visibility, record), undefined, undefined, {
    held: {
      tasks: withheldTasks(visibility, record),
      agreement: (id) => visibility.hidesAgreement(CID, id),
    },
  });
};

describe("the graph a pair's worker reads", () => {
  test("its sibling's Claim, question and the agreement are not in its status", () => {
    const text = statusFor(claimed(), TWO);

    expect(text).toContain('SR-1 · "Security review · codex gpt-6-sol · Daybreak" · task · review');
    expect(text).toContain("Another pair of SR: its work is held from you until SR settles.");
    expect(text).toContain("Agreement: held from every agent until SR settles.");
    expect(text).not.toContain("tenant id");
    expect(text).not.toContain("Question");
  });

  test("the pair itself still reads its own Claim and question", () => {
    const text = statusFor(claimed(), ONE);

    expect(text).toContain("tenant id is taken from the query string");
    expect(text).toContain("Question tenants");
  });

  test("the JSON it is given holds no Claim and no question of its sibling", () => {
    const record = claimed();
    const graph = seenRecord(seenBy(record, TWO), record).graph;
    const theirs = graph.attempts.find((a) => a.taskId === SR1);

    expect(theirs).toMatchObject({ state: "review", claim: null });
    expect(graph.openQuestions).toEqual([]);
    expect(JSON.stringify(graph)).not.toContain("tenant id");
    // The Lead's record is the one the store holds.
    expect(seenRecord(seenBy(record, LEAD), record)).toBe(record);
  });
});

describe("the events a pair's worker is sent", () => {
  const message = (target: typeof MessageTarget.Type) =>
    ConstellationEvent.cases.OperatorMessageSent.make({
      constellationId: CID,
      revision: 1,
      id: "m1",
      authority: "conversation",
      target,
      text: "SR-1 says the tenant id comes from the query string.",
    });

  test("its sibling's Claim and what the Lead is told of it are both held; its own are not", () => {
    const record = sweeping();

    const { events } = decideConstellation(
      record,
      C.WorkerClaim.make({ constellationId: CID, attemptId: draft(SR1, "w1").id, claim: CLAIM }),
      ctx({
        binding: { kind: "session", sessionId: ONE },
        claimProbe: { dirtyPaths: [], branch: CLAIM.branch, head: CLAIM.head },
      })
    );

    const sent = (session: SessionId) => {
      const after = foldDecision(record, events);
      const withheld = withheldTasks(seenBy(after, session), after);

      return events.flatMap((committed) => {
        const event = graphEvent(committed);

        return event !== null && !withheldEvent(after, withheld, event) ? [event._tag] : [];
      });
    };

    expect(sent(LEAD)).toEqual(["AttemptClaimed", "NotificationQueued"]);
    expect(sent(TWO)).toEqual([]);
    // A worker never reads the Lead's queue, its own Claim's notification included.
    expect(sent(ONE)).toEqual(["AttemptClaimed"]);
  });

  test("a message to the Lead or to its sibling is held; one to every worker or to itself is not", () => {
    const record = sweeping();
    const withheld = withheldTasks(seenBy(record, TWO), record);

    const held = (target: typeof MessageTarget.Type) =>
      withheldEvent(record, withheld, message(target));

    expect(held(MessageTarget.cases.Lead.make({}))).toBe(true);
    expect(held(MessageTarget.cases.Worker.make({ attemptId: draft(SR1, "w1").id }))).toBe(true);
    expect(held(MessageTarget.cases.Worker.make({ attemptId: draft(SR2, "w2").id }))).toBe(false);
    expect(held(MessageTarget.cases.All.make({}))).toBe(false);
  });
});

const codes = (record: ConstellationRecord, command: ConstellationCommand, context = ctx()) =>
  decideConstellation(record, command, context).rejection?.findings.map((f) => f.code) ?? [];

describe("a pair never builds on its sibling", () => {
  test("a pair can't be made to wait on another pair, directly or through a Task between", () => {
    const record = planned([review(), task(A, [SR1])]);

    const wait = (on: typeof A) =>
      C.Plan.make({
        constellationId: CID,
        operations: [
          PlanOperation.cases.Edit.make({ taskId: SR2, revision: 0, task: { deps: [on] } }),
        ],
      });

    expect(codes(record, wait(SR1))).toEqual(["E-SWEEP-INDEPENDENT"]);
    expect(codes(record, wait(A))).toEqual(["E-SWEEP-INDEPENDENT"]);
  });

  test("a sibling's Logbook stays closed even to a pair that depends on it", () => {
    const record = sweeping();

    // A graph from before the Plan rule: SR-2 waits on SR-1.
    const waiting: ConstellationRecord = {
      ...record,
      graph: new Constellation({
        ...graphData(record.graph),
        tasks: record.graph.tasks.map((t) =>
          t.id === SR2
            ? new Task({ ...taskData(t), deps: [SR1], revision: t.revision, canceled: t.canceled })
            : t
        ),
      }),
    };

    const two = { kind: "session", sessionId: TWO } as const;

    expect(canReadLogbook(two, waiting, SR1)).toBe(false);
    expect(canReadLogbook(two, waiting, SR2)).toBe(true);
    expect(canReadLogbook({ kind: "session", sessionId: LEAD }, waiting, SR1)).toBe(true);
  });
});

describe("each pair sweeps in its own worktree, on its own branch and session", () => {
  const dispatch = (
    tasks: ReadonlyArray<{ taskId: typeof SR; worker: WorkerPlacement }>
  ): ConstellationCommand => C.Dispatch.make({ constellationId: CID, tasks: [...tasks] });

  const both = ctx({ attempts: [draft(SR1, "w1", ONE), draft(SR2, "w2", TWO)] });

  test.each([
    ["a worktree", WorkerPlacement.cases.New.make({ hostId: HOST, worktree: "/tmp/shared" })],
    ["a branch", WorkerPlacement.cases.New.make({ hostId: HOST, branch: "review" })],
    ["a session", WorkerPlacement.cases.Existing.make({ sessionId: ONE })],
  ])("the review Task can't be dispatched with %s every pair would share", (_what, worker) => {
    const record = planned([review()]);

    expect(codes(record, dispatch([{ taskId: SR, worker }]), both)).toContain("E-SWEEP-WORKTREE");
  });

  test("two pairs named one by one can't be given the same worktree", () => {
    const shared = WorkerPlacement.cases.New.make({ hostId: HOST, worktree: "/tmp/shared" });

    expect(
      codes(
        planned([review()]),
        dispatch([
          { taskId: SR1, worker: shared },
          { taskId: SR2, worker: shared },
        ]),
        both
      )
    ).toContain("E-SWEEP-WORKTREE");
  });

  test("a pair's prepared Attempt in its sibling's worktree or on its branch is not started", () => {
    const record = apply(
      planned([review()]),
      dispatch([{ taskId: SR1, worker: NEW }]),
      ctx({ attempts: [draft(SR1, "w1", ONE)] })
    );

    const alone = dispatch([{ taskId: SR2, worker: NEW }]);
    const mine = draft(SR2, "w2", TWO);
    const there = new Attempt({ ...attemptData(mine), worktree: "/tmp/w1/" });
    const onBranch = new Attempt({ ...attemptData(mine), branch: "polaris/SR-1" });

    expect(codes(record, alone, ctx({ attempts: [draft(SR2, "w2", TWO)] }))).toEqual([]);
    expect(codes(record, alone, ctx({ attempts: [there] }))).toEqual(["E-SWEEP-WORKTREE"]);
    expect(codes(record, alone, ctx({ attempts: [onBranch] }))).toEqual(["E-SWEEP-WORKTREE"]);
  });
});
