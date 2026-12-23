/**
 * Loops for previews (Paper "Polaris — Loops" L1–L5): a sweep-and-fix Loop over open
 * Vulnerabilities running, exited, stopped at its cap and looked back at, and a lint Loop.
 */
import {
  Attempt,
  ConstellationId,
  CountSource,
  ExitCondition,
  Loop,
  LoopReading,
  LoopRound,
  type LoopStatus,
  type Severity,
  Task,
  TaskId,
  WorkerActivity,
  WorkerLiveness,
  TurnId,
  VulnerabilityId,
} from "@polaris/protocol";
import { merged, startedRecord } from "../model/fold.ts";
import type { ConstellationRecord } from "../model/index.ts";
import { attempt, constellationOf, task, worker } from "./graph.ts";
import { session } from "./sessions.ts";

const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const A = "A · Map the attack surface";

const B = "B · Harden sign-in, authorization and uploads";

const VULNERABILITIES = ExitCondition.cases.Count.make({
  of: CountSource.cases.OpenVulnerabilities.make({ severity: "high" }),
  atMost: 0,
});

const LINT = ExitCondition.cases.Command.make({ command: "bun run lint" });

type Spec = Parameters<typeof task>[0] & {
  readonly round?: number;
  readonly loop?: { readonly until: ExitCondition; readonly cap: number };
};

const loopTask = (spec: Spec) =>
  new Task(merged(task(spec), { loop: spec.loop ?? null, round: spec.round ?? null }));

/** Each Round's fix Tasks under L1 (Round 1 first), with what each closed. */
const FIXES = [
  [
    ["F1", "Fix: sign-in has no rate limit"],
    ["F2", "Fix: export skips the role check"],
    ["F3", "Fix: upload path escapes its folder"],
  ],
  [
    ["F4", "Fix: session cookie lacks SameSite"],
    ["F5", "Fix: reset token is logged"],
  ],
  [
    ["F6", "Fix: reset link never expires"],
    ["F7", "Fix: upload trusts the file type"],
  ],
  [["F10", "Fix: invite link reusable"]],
  [["F12", "Fix: renamed file skips the type check"]],
] as const;

const fixesIn = (round: number) => FIXES[round - 1] ?? [];

const auditTasks = (cap: number, rounds: number) => [
  task({ id: "A", title: A, group: A }),
  ...[
    ["A1", "List routes and their guards"],
    ["A2", "Map upload paths"],
    ["A3", "Read the threat model"],
  ].map(([id = "", title = ""]) => task({ id, title, group: A, parent: "A" })),
  loopTask({
    id: "L1",
    title: "Sweep and fix until clean",
    group: B,
    loop: { until: VULNERABILITIES, cap },
  }),
  loopTask({ id: "S1", title: "Sweep sign-in and sessions", group: B, parent: "L1" }),
  loopTask({
    id: "S2",
    title: "Sweep authorization and uploads",
    group: B,
    parent: "L1",
    ui: true,
  }),
  ...Array.from({ length: rounds }, (_, n) => n + 1).flatMap((round) =>
    fixesIn(round).map(([id, title]) => loopTask({ id, title, group: B, parent: "L1", round }))
  ),
  loopTask({
    id: "C1",
    title: "Re-check open vulnerabilities",
    group: B,
    parent: "L1",
    ui: true,
    deps: fixesIn(rounds).map(([id]) => id),
  }),
  task({ id: "G1", title: "Fixes merged to main", kind: "gate", group: B, deps: ["L1"] }),
  task({ id: "C", title: "Write the audit report", deps: ["G1"] }),
];

/** Another Constellation whose Lead dismissed a record of the same library. */
const OTHER_CONSTELLATION = ConstellationId.make("c-billing");

const count = (
  counts: Partial<Record<Severity, number>>,
  dismissed: Partial<typeof DISMISSED> = {}
) => {
  const breakdown = (["critical", "high", "medium", "low"] as const).map((severity) => ({
    severity,
    count: counts[severity] ?? 0,
  }));

  return LoopReading.cases.Count.make({
    count: (counts.critical ?? 0) + (counts.high ?? 0),
    breakdown,
    ...dismissed,
    summary: null,
  });
};

/** What the leads dismissed of the last reading: two of its own, one by another's, 7 left out. */
const DISMISSED = {
  leadDismissed: [
    {
      id: VulnerabilityId.make("V-13"),
      severity: "high" as const,
      reason: "false-positive",
      note: "The refresh handler logs only the token's hash; read at src/auth/refresh.ts:41.",
      reopened: false,
    },
    {
      id: VulnerabilityId.make("V-9"),
      severity: "medium" as const,
      reason: "mitigated",
      note: "The proxy strips the header before it reaches the app.",
      reopened: false,
      by: OTHER_CONSTELLATION,
    },
    {
      id: VulnerabilityId.make("V-7"),
      severity: "medium" as const,
      reason: "used-in-tests",
      note: "Only the fixture server reads it.",
      reopened: true,
    },
  ],
  leadDismissedTotal: 10,
  leadDismissedBySeverity: [
    { severity: "high" as const, count: 1 },
    { severity: "medium" as const, count: 5 },
    { severity: "low" as const, count: 4 },
  ],
};

const round = (
  n: number,
  started: number,
  reading: LoopReading | null,
  checked: number | null = null,
  met = false
) =>
  new LoopRound({
    round: n,
    startedAt: at(started),
    reading,
    met: reading === null ? null : met,
    checkedAt: reading === null ? null : at(checked ?? started - 30),
    after: reading === null ? null : TaskId.make("C1"),
  });

const loopOf = (
  until: ExitCondition,
  cap: number,
  status: LoopStatus,
  rounds: ReadonlyArray<LoopRound>
) =>
  new Loop({
    taskId: TaskId.make("L1"),
    until,
    cap,
    round: rounds.length,
    status,
    rounds: [...rounds],
    endedBy: null,
    endedReason: null,
    handedUpAt: null,
    handedUpReason: null,
  });

/** Every child of L1 accepted in Round `n`, its fix Tasks too; `except` keeps some out. */
const roundAttempts = (n: number, minutes: number, except: ReadonlyArray<string> = []) =>
  ["S1", "S2", ...fixesIn(n).map(([id]) => id), "C1"].flatMap((taskId, k) =>
    except.includes(taskId)
      ? []
      : [
          new Attempt(
            merged(attempt({ taskId, state: "accepted", minutes: minutes - k * 4, n }), {
              round: n,
            })
          ),
        ]
  );

const mapped = ["A1", "A2", "A3"].map((taskId, n) =>
  attempt({ taskId, state: "accepted", minutes: 230 - n * 10, mergedHead: `aa1${n}` })
);

const liveness = (command: string) =>
  new WorkerLiveness({
    current: new WorkerActivity({
      itemId: "i-f7",
      turnId: TurnId.make("t-f7"),
      command,
      startedAt: Date.now() - 60_000,
    }),
    lastOutputAt: Date.now() - 15_000,
    contextPercent: 34,
    queuedInput: 0,
  });

/** What each working fix Task's worker is running. */
const RUNNING = new Map([
  ["F7", "bun test uploads"],
  ["F4", "bun run lint jobs/"],
]);

const recordOf = (
  name: string,
  tasks: ReadonlyArray<Task>,
  attempts: ReadonlyArray<Attempt>,
  loop: Loop
): ConstellationRecord => {
  const base = startedRecord(
    constellationOf({
      name,
      revision: 64,
      tasks: [...tasks],
      attempts: [...attempts],
      loops: [loop],
      pendingNotifications: [],
      openQuestions: [],
    }),
    64
  );

  return {
    ...base,
    projections: base.projections.map((p) => {
      const command = RUNNING.get(p.taskId);

      return command === undefined ? p : merged(p, { liveness: liveness(command) });
    }),
    digests: [],
    handovers: [],
    proposals: [],
  };
};

const R1 = count({ high: 2, medium: 3, low: 1 });

const R2 = count({ high: 1, medium: 2, low: 1 });

/** L1: Round 3 of 5 running; F7 is fixing V14 and C1 waits on it. */
export const loopRunningRecord = () =>
  recordOf(
    "Sign-in and uploads audit",
    auditTasks(5, 3),
    [
      ...mapped,
      ...roundAttempts(1, 200),
      ...roundAttempts(2, 140),
      ...roundAttempts(3, 60, ["F7", "C1"]),
      new Attempt(
        merged(attempt({ taskId: "F7", state: "working", minutes: 4, n: 3 }), { round: 3 })
      ),
    ],
    loopOf(VULNERABILITIES, 5, "running", [
      round(1, 205, R1, 160),
      round(2, 150, R2, 90),
      round(3, 80, null),
    ])
  );

/** L2: the re-check after Round 3 found nothing at High or above; Rounds 4 and 5 not needed. */
export const loopExitedRecord = () =>
  recordOf(
    "Sign-in and uploads audit",
    auditTasks(5, 3),
    [...mapped, ...roundAttempts(1, 200), ...roundAttempts(2, 140), ...roundAttempts(3, 60)],
    loopOf(VULNERABILITIES, 5, "exited", [
      round(1, 205, R1, 160),
      round(2, 150, R2, 90),
      round(3, 80, count({ medium: 2, low: 1 }, DISMISSED), 8, true),
    ])
  );

/** L3: five Rounds and V21 still reproduces; stopped at the cap, waiting on the lead. */
export const loopCappedRecord = () =>
  recordOf(
    "Sign-in and uploads audit",
    auditTasks(5, 5),
    [...mapped, ...[1, 2, 3, 4, 5].flatMap((n) => roundAttempts(n, 260 - n * 45))],
    loopOf(VULNERABILITIES, 5, "capped", [
      round(1, 250, R1, 220),
      round(2, 205, R2, 175),
      round(3, 160, count({ high: 1, medium: 2 }), 130),
      round(4, 115, count({ high: 1, medium: 1 }), 85),
      round(5, 70, count({ high: 1, medium: 1 }), 10),
    ])
  );

const LINT_TASKS = [
  task({
    id: "A",
    title: "A · Read the module and its tests",
    group: "A · Read the module and its tests",
  }),
  ...["A1", "A2", "A3"].map((id) =>
    task({ id, title: `Read ${id}`, group: "A · Read the module and its tests", parent: "A" })
  ),
  loopTask({
    id: "L1",
    title: "Lint until clean",
    group: "B · Lint uploads and jobs",
    loop: { until: LINT, cap: 4 },
  }),
  loopTask({
    id: "S1",
    title: "Run lint and group errors",
    group: "B · Lint uploads and jobs",
    parent: "L1",
  }),
  loopTask({
    id: "F3",
    title: "Fix unused imports in uploads/",
    group: "B · Lint uploads and jobs",
    parent: "L1",
    round: 2,
    ui: true,
  }),
  loopTask({
    id: "F4",
    title: "Fix no-floating-promises in jobs/",
    group: "B · Lint uploads and jobs",
    parent: "L1",
    round: 2,
  }),
  loopTask({
    id: "C1",
    title: "Re-run lint",
    group: "B · Lint uploads and jobs",
    parent: "L1",
    deps: ["F3", "F4"],
  }),
  task({
    id: "G1",
    title: "Fixes merged to main",
    kind: "gate",
    group: "B · Lint uploads and jobs",
    deps: ["L1"],
  }),
  task({ id: "C", title: "Open the pull request", deps: ["G1"] }),
];

const lintRound1 = LoopReading.cases.Command.make({
  command: "bun run lint",
  exitCode: 1,
  summary: "12 errors",
  count: 12,
});

/** L5: Round 2 of 4 of a lint Loop: round 1 left 12 errors; F4 works on jobs/. */
export const loopLintRecord = () =>
  recordOf(
    "Tidy the upload module",
    LINT_TASKS,
    [
      ...mapped,
      ...["S1", "C1"].map(
        (taskId, k) =>
          new Attempt(
            merged(attempt({ taskId, state: "accepted", minutes: 90 - k * 20, n: 1 }), {
              round: 1,
            })
          )
      ),
      ...["S1", "F3"].map(
        (taskId, k) =>
          new Attempt(
            merged(attempt({ taskId, state: "accepted", minutes: 40 - k * 10, n: 2 }), {
              round: 2,
            })
          )
      ),
      new Attempt(
        merged(attempt({ taskId: "F4", state: "working", minutes: 3, n: 2 }), { round: 2 })
      ),
    ],
    loopOf(LINT, 4, "running", [
      new LoopRound({
        round: 1,
        startedAt: at(95),
        reading: lintRound1,
        met: false,
        checkedAt: at(50),
        after: TaskId.make("C1"),
      }),
      round(2, 48, null),
    ])
  );

/** The loop workers' sessions, so their rows read the Harness and model as the mock does. */
export const loopSessions = [
  ...["S1", "F1", "F2", "F4", "F5", "F6", "F7", "F10", "F12"].map((id) =>
    session(worker(id), { title: id, state: id === "F7" || id === "F4" ? "working" : "idle" })
  ),
  ...["S2", "F3", "C1"].map((id) =>
    session(worker(id), { title: id, harness: "claude", model: "mythos", state: "idle" })
  ),
];
