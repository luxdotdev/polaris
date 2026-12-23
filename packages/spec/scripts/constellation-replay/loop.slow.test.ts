import { setDefaultTimeout, test } from "bun:test";
import {
  Attempt,
  AttemptCause,
  AttemptId,
  Claim,
  Constellation,
  ConstellationId,
  ConstellationNotification,
  ConstellationSettings,
  CountSource,
  ExitCondition,
  LoopReading,
  NotificationItem,
  Task,
  TaskId,
} from "../../../protocol/src/constellation/domain.ts";
import { DomainEvent } from "../../../protocol/src/events.ts";
import { HostId, SessionId, WorkspaceId } from "../../../protocol/src/ids.ts";
import type { ConstellationTrace } from "./index.ts";
import { expectVerdicts } from "./harness.testing.ts";

const host = HostId.make("lead-host");

const lead = SessionId.make("lead");

const worker = SessionId.make("worker");

const constellationId = ConstellationId.make("graph");

const E = DomainEvent.cases;

const time = "2026-10-01T00:00:00Z";

const graph = { constellationId, revision: 1 };

const L = TaskId.make("L");

const A = TaskId.make("A");

const command = "bun run lint";

const lint = ExitCondition.cases.Command.make({ command });

const count = (severity: "high" | "medium", atMost: number) =>
  ExitCondition.cases.Count.make({
    of: CountSource.cases.OpenVulnerabilities.make({ severity }),
    atMost,
  });

const tightened = (until: ExitCondition) =>
  batch([E.LoopTightened.make({ ...round(1), until, by: "lead" })]);

const round = (n: number) => ({ ...graph, taskId: L, round: n, at: time });

/** Loop L over Task A, running, with Round cap `cap`. */
const started = (cap: number, until: ExitCondition = lint) => [
  E.ConstellationStarted.make({
    ...graph,
    constellation: new Constellation({
      id: constellationId,
      workspaceId: WorkspaceId.make("workspace"),
      hostId: host,
      leadSessionId: lead,
      name: "Graph",
      state: "planning",
      revision: 0,
      settings: new ConstellationSettings({}),
      tasks: [],
      attempts: [],
      pendingNotifications: [],
      createdAt: time,
      updatedAt: time,
    }),
  }),
  E.TaskDeclared.make({
    ...graph,
    task: new Task({
      id: L,
      title: "L",
      brief: "",
      kind: "task",
      loop: { until, cap },
      revision: 1,
      canceled: false,
    }),
  }),
  E.TaskDeclared.make({
    ...graph,
    task: new Task({
      id: A,
      title: "A",
      brief: "Run A",
      kind: "task",
      parent: L,
      revision: 1,
      canceled: false,
    }),
  }),
  E.ConstellationStateChanged.make({ ...graph, state: "running" }),
];

/** One Attempt on A from start to Accept, stamped with `stamp` as its Round. */
const attempt = (id: string, stamp: number, previous: string | null) => {
  const attemptId = AttemptId.make(id);
  const target = { ...graph, attemptId, attemptRevision: 2 };
  const head = `head-${id}`;

  return [
    E.AttemptStarted.make({
      ...graph,
      attempt: new Attempt({
        id: attemptId,
        taskId: A,
        revision: 1,
        cause:
          previous === null
            ? AttemptCause.cases.Initial.make({})
            : AttemptCause.cases.Followup.make({ ref: AttemptId.make(previous) }),
        by: lead,
        sessionId: worker,
        hostId: host,
        worktree: "/temp/A",
        branch: "polaris/graph/A",
        base: "base",
        state: "working",
        round: stamp,
        claimedAt: null,
        approvedByUserAt: null,
        handedUpAt: null,
        handedUpReason: null,
        nudgedAt: null,
        startedAt: time,
      }),
    }),
    E.AttemptClaimed.make({
      ...target,
      claim: new Claim({
        branch: "polaris/graph/A",
        head,
        commits: [head],
        receipts: [],
        notDone: [],
        followups: [],
        questions: [],
        outsideArea: [],
        decisions: [],
        summary: "Done",
      }),
    }),
    E.NotificationQueued.make({
      ...graph,
      notification: new ConstellationNotification({
        id: `settle-${id}`,
        queuedAt: time,
        item: NotificationItem.cases.Settled.make({ attemptId, state: "review" }),
      }),
    }),
    E.AttemptAccepted.make({ ...target, mergedHead: head, receipts: [], evidence: "asserted" }),
  ];
};

/** What a check of the Round reads: the Round's accepted Attempt and the head it merged. */
const basis = (id: string) => ({ attempts: [AttemptId.make(id)], head: `head-${id}` });

/** The Daemon's record of a command run on Attempt `id`'s Round, before anything is spawned. */
const ran = (n: number, id: string, run = `run-${id}-r${n}`, replaces: string | null = null) =>
  E.LoopCheckStarted.make({
    ...round(n),
    run: { id: run, basis: basis(id), process: null },
    replaces,
  });

/** Its record of the run's process, held until this commits. */
const spawned = (n: number, runId: string) =>
  E.LoopCheckSpawned.make({
    ...round(n),
    runId,
    process: { pid: 4242, pgid: 4242, started: time, boot: "boot" },
  });

const settled = (n: number, runId: string, outcome: "ended" | "orphaned" | "unspawned") =>
  E.LoopCheckSettled.make({ ...round(n), runId, outcome });

/** A run as the Daemon commits one: the run, replacing `replaces`, then its process. */
const run = (n: number, id: string, runId = `run-${id}-r${n}`, replaces: string | null = null) => [
  batch([ran(n, id, runId, replaces)]),
  batch([spawned(n, runId)]),
];

/** The reading of Attempt `id`'s Round by `run`; a check that did not run names no run. */
const checked = (n: number, exitCode: number | null, id: string, run = `run-${id}-r${n}`) =>
  E.LoopChecked.make({
    ...round(n),
    reading: LoopReading.cases.Command.make({ command, exitCode, summary: "", count: null }),
    met: exitCode === 0,
    after: A,
    basis: exitCode === null ? { ...basis(id), head: null } : basis(id),
    runId: exitCode === null ? null : run,
  });

const told = (id: string, n: number, outcome: "round" | "exited" | "capped" | "unchecked") =>
  E.NotificationQueued.make({
    ...graph,
    notification: new ConstellationNotification({
      id,
      queuedAt: time,
      item: NotificationItem.cases.Loop.make({ taskId: L, round: n, outcome }),
    }),
  });

const batch = (events: ReadonlyArray<DomainEvent>) => ({ hostId: host, events });

/** A run of Attempt `id`'s Round whose check fails: the next Round starts. */
const next = (n: number, id: string) => [
  ...run(n, id),
  batch([checked(n, 1, id), E.LoopRoundStarted.make(round(n + 1)), told(`r${n}`, n + 1, "round")]),
];

const capped = (n: number, id: string) => [
  ...run(n, id),
  batch([
    checked(n, 1, id),
    E.LoopStopped.make({ ...round(n), cause: "cap" }),
    told(`c${n}`, n, "capped"),
  ]),
];

const exited = (id: string, run = `run-${id}-r1`) =>
  batch([checked(1, 0, id, run), E.LoopExited.make(round(1)), told("x", 1, "exited")]);

/** The check of Attempt `id`'s Round did not run: the Loop stops for the Lead. */
const unchecked = (id: string) =>
  batch([
    checked(1, null, id),
    E.LoopStopped.make({ ...round(1), cause: "check" }),
    told("u", 1, "unchecked"),
  ]);

const trace = (batches: ConstellationTrace["batches"]): ConstellationTrace => ({
  version: 1,
  ownerHostId: host,
  batches,
});

setDefaultTimeout(600_000);

test("Loops replay against complete Rounds, the cap and each Attempt's Round", async () => {
  const one = [batch(started(2)), batch(attempt("a1", 1, null))];
  const two = [...one, ...next(1, "a1"), batch(attempt("a2", 2, "a1"))];

  await expectVerdicts([
    ["an unmet check starts Round 2 with a new Attempt", trace(two), true],
    ["a met check exits the Loop", trace([...one, ...run(1, "a1"), exited("a1")]), true],
    [
      "a check before the Round's Task is accepted",
      trace([batch(started(2)), batch(attempt("a1", 1, null).slice(0, 3)), ...next(1, "a1")]),
      false,
    ],
    [
      "a second check of a Round with no new Attempt",
      trace([...one, ...next(1, "a1"), ...capped(2, "a1")]),
      false,
    ],
    [
      "an exit on a check that did not pass",
      trace([
        ...one,
        ...run(1, "a1"),
        batch([checked(1, 1, "a1"), E.LoopExited.make(round(1)), told("x", 1, "exited")]),
      ]),
      false,
    ],
    [
      "a Round past the cap",
      trace([batch(started(1)), batch(attempt("a1", 1, null)), ...next(1, "a1")]),
      false,
    ],
    [
      "an Attempt stamped with the Round before",
      trace([...one, ...next(1, "a1"), batch(attempt("a2", 1, "a1"))]),
      false,
    ],
    [
      "a raised cap runs the Round the old cap stopped",
      trace([
        ...two,
        ...capped(2, "a2"),
        batch([
          E.LoopCapRaised.make({ ...graph, taskId: L, cap: 3, at: time, by: "user" }),
          E.LoopRoundStarted.make(round(3)),
          told("r2", 3, "round"),
        ]),
        batch(attempt("a3", 3, "a2")),
      ]),
      true,
    ],
    [
      "a Round started on an ended Loop",
      trace([
        ...one,
        batch([E.LoopEnded.make({ ...round(1), by: "lead" })]),
        batch([E.LoopCapRaised.make({ ...graph, taskId: L, cap: 5, at: time, by: "user" })]),
      ]),
      false,
    ],
  ]);
});

test("a command reading replays only as the recorded run of the Round as it stands", async () => {
  const one = [batch(started(2)), batch(attempt("a1", 1, null))];
  const restarted = [...one, ...run(1, "a1"), ...run(1, "a1", "run-2", "run-a1-r1")];

  await expectVerdicts([
    ["an exit read by no recorded run", trace([...one, exited("a1")]), false],
    [
      "a restart's run replaces the unread one and reads the Round",
      trace([...restarted, exited("a1", "run-2")]),
      true,
    ],
    [
      "an exit read by the run a restart replaced",
      trace([...restarted, exited("a1", "run-a1-r1")]),
      false,
    ],
    [
      "a second run that does not name the unread one",
      trace([...one, ...run(1, "a1"), ...run(1, "a1", "run-2", null)]),
      false,
    ],
    [
      "an exit read on another head than the run started on",
      trace([
        ...one,
        ...run(1, "a1"),
        batch([
          E.LoopChecked.make({
            ...round(1),
            reading: LoopReading.cases.Command.make({
              command,
              exitCode: 0,
              summary: "",
              count: null,
            }),
            met: true,
            after: A,
            basis: { ...basis("a1"), head: "moved" },
            runId: "run-a1-r1",
          }),
          E.LoopExited.make(round(1)),
          told("x", 1, "exited"),
        ]),
      ]),
      false,
    ],
    [
      "an exit read by a run recorded with nothing spawned",
      trace([...one, batch([ran(1, "a1")]), exited("a1")]),
      false,
    ],
    [
      "a process recorded for no recorded run",
      trace([...one, batch([spawned(1, "no-run")])]),
      false,
    ],
    [
      "a process recorded twice for one run",
      trace([...one, ...run(1, "a1"), batch([spawned(1, "run-a1-r1")])]),
      false,
    ],
    [
      "a restart settles a run that had no process, and the run after it reads the Round",
      trace([
        ...one,
        batch([ran(1, "a1")]),
        batch([settled(1, "run-a1-r1", "unspawned")]),
        ...run(1, "a1", "run-2"),
        exited("a1", "run-2"),
      ]),
      true,
    ],
    [
      "a run with a process settled as never spawned",
      trace([...one, ...run(1, "a1"), batch([settled(1, "run-a1-r1", "unspawned")])]),
      false,
    ],
    [
      "an exit read by a run a restart settled",
      trace([...one, ...run(1, "a1"), batch([settled(1, "run-a1-r1", "orphaned")]), exited("a1")]),
      false,
    ],
    [
      "a check that did not run keeps the recorded run; settled, then rechecked and read",
      trace([
        ...one,
        ...run(1, "a1"),
        unchecked("a1"),
        batch([settled(1, "run-a1-r1", "ended")]),
        batch([E.LoopRecheckRequested.make({ ...round(1), by: "lead" })]),
        ...run(1, "a1", "run-2"),
        exited("a1", "run-2"),
      ]),
      true,
    ],
    [
      "a recheck taken beside a recorded run nobody settled",
      trace([
        ...one,
        ...run(1, "a1"),
        unchecked("a1"),
        batch([E.LoopRecheckRequested.make({ ...round(1), by: "lead" })]),
      ]),
      false,
    ],
    [
      "a run recorded before the Round's Task is accepted",
      trace([batch(started(2)), batch(attempt("a1", 1, null).slice(0, 3)), ...run(1, "a1")]),
      false,
    ],
  ]);
});

test("a count Loop's tightened bar replays; a looser one, or a command's, is refused", async () => {
  const high = [batch(started(2, count("high", 1)))];

  await expectVerdicts([
    [
      "a count tightened twice",
      trace([...high, tightened(count("medium", 1)), tightened(count("medium", 0))]),
      true,
    ],
    [
      "a count loosened to what it was",
      trace([...high, tightened(count("medium", 1)), tightened(count("high", 1))]),
      false,
    ],
    ["a wider count with a higher bound", trace([...high, tightened(count("medium", 2))]), false],
    [
      "a command Loop given a count",
      trace([batch(started(2)), tightened(count("high", 0))]),
      false,
    ],
  ]);
});
