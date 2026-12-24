/**
 * Two Constellations in one Workspace (Paper C1, C5): "Constellations v1" led by a Claude Code
 * session with seven workers (one on devbox), and "Bench leases" led by Codex with three; plus
 * a plain session. Shared by the sidebar, Needs you, Review, Settings and Usage previews.
 */
import {
  AgentSession,
  ApprovalRequest,
  Attempt,
  AttemptCause,
  AttemptId,
  Capability,
  CheckReceipt,
  Claim,
  Constellation,
  ConstellationId,
  ConstellationNotification,
  ConstellationQuestion,
  ConstellationSettings,
  ContextUsage,
  HostId,
  NotificationItem,
  OpenQuestion,
  RequestId,
  Sequence,
  SessionId,
  Task,
  TaskId,
  TaskProjection,
  TaskState,
  ToolCallReference,
  TurnId,
  Workspace,
  WorkspaceId,
  WorktreeSetupRun,
} from "@polaris/protocol";
import type { HostView } from "../../../../shared/api.ts";
import { type HostModel, modelFromSnapshot, type SessionEntry } from "../../../store/hostModel.ts";
import { resourcesFromSnapshot, WORKER_SLOTS } from "../../../store/hostResources.ts";
import { asPlain } from "../../../store/plain.ts";
import type { ConstellationView } from "../source.ts";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const hostView = (key: string, label: string): HostView => ({
  key,
  label,
  colour: null,
  alias: key === "local" ? null : key,
  kind: key === "local" ? "local" : "ssh",
  proofHarness: false,
  status: {
    state: "connected",
    failure: null,
    attempt: 0,
    since: 0,
    nextAttemptAt: null,
    host: {
      hostId: HostId.make(`h-${key}`),
      hostname: key,
      platform: key === "local" ? "darwin-arm64" : "linux-x64",
      daemonVersion: "0.0.0",
      homeDir: "/Users/lucas",
      startedAt: ago(600),
    },
    capabilities: Capability.literals,
    epoch: 1,
    latencyMs: null,
    lastSeenAt: null,
  },
});

export const HOSTS: ReadonlyArray<HostView> = [
  hostView("local", "Vega Studio"),
  hostView("devbox", "devbox"),
];

const LOCAL = HostId.make("h-local");

const DEVBOX = HostId.make("h-devbox");

const POLARIS = WorkspaceId.make("w-polaris");

interface SessionSeed {
  readonly id: string;
  readonly harness: "claude" | "codex";
  readonly title: string;
  readonly state: AgentSession["state"];
  readonly minutes: number;
  /** Context used, 0–1. */
  readonly context?: number;
}

const session = (seed: SessionSeed) =>
  new AgentSession({
    id: SessionId.make(seed.id),
    workspaceId: POLARIS,
    harness: seed.harness,
    title: seed.title,
    cwd: "/Users/lucas/code/polaris",
    worktreeId: null,
    state: seed.state,
    permissionMode: "supervised",
    model: seed.harness === "codex" ? "gpt-6.1-sol" : "claude-opus-5-5",
    effort: "high",
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 6,
    contextUsage:
      seed.context === undefined
        ? null
        : new ContextUsage({
            usedTokens: Math.round(seed.context * 400_000),
            windowTokens: 400_000,
          }),
    lastError: null,
    createdAt: ago(seed.minutes),
    updatedAt: ago(Math.min(seed.minutes, 2)),
  });

const entry = (s: AgentSession, pending: ReadonlyArray<ApprovalRequest> = []): SessionEntry => ({
  session: s,
  pendingApprovals: pending,
  lastTurnPreview: null,
  subagents: [],
});

const approval = (sessionId: string, detail: string, minutes: number) =>
  new ApprovalRequest({
    id: RequestId.make(`r-${sessionId}`),
    sessionId: SessionId.make(sessionId),
    turnId: TurnId.make(`${sessionId}-t5`),
    kind: "command",
    title: "Run a command",
    detail,
    options: [],
    openedAt: ago(minutes),
  });

interface TaskSeed {
  readonly id: string;
  readonly title: string;
  readonly kind?: "task" | "gate";
  readonly deps?: ReadonlyArray<string>;
  readonly area?: ReadonlyArray<string>;
  readonly group: string;
  readonly parent?: string;
}

const task = (seed: TaskSeed) =>
  new Task({
    id: TaskId.make(seed.id),
    title: seed.title,
    kind: seed.kind ?? "task",
    deps: (seed.deps ?? []).map((d) => TaskId.make(d)),
    area: [...(seed.area ?? [])],
    brief: `${seed.title}: see the spec.`,
    criteria: [],
    suggested: null,
    group: seed.group,
    parent: seed.parent === undefined ? null : TaskId.make(seed.parent),
    revision: 1,
    canceled: false,
  });

interface AttemptSeed {
  readonly constellation: string;
  readonly task: string;
  readonly session: string;
  readonly lead: string;
  readonly state: Attempt["state"];
  readonly minutes: number;
  readonly host?: HostId;
  readonly claim?: Claim;
  /** Minutes since the Daemon's one nudge. */
  readonly nudged?: number;
  /** Minutes since the Lead handed the Claim up. */
  readonly handedUp?: number;
  /** A blocked Attempt's targets and reason. */
  readonly blocked?: { readonly on: ReadonlyArray<string>; readonly reason: string };
}

const attempt = (seed: AttemptSeed) =>
  new Attempt({
    id: AttemptId.make(`${seed.constellation}-${seed.task}-1`),
    taskId: TaskId.make(seed.task),
    revision: 2,
    cause: AttemptCause.cases.Initial.make({}),
    by: SessionId.make(seed.lead),
    sessionId: SessionId.make(seed.session),
    hostId: seed.host ?? LOCAL,
    worktree: `/Users/lucas/code/polaris.worktrees/${seed.constellation}/${seed.task}`,
    branch: `polaris/${seed.constellation}/${seed.task.toLowerCase()}`,
    base: "main",
    state: seed.state,
    claim: seed.claim ?? null,
    nudgedAt: seed.nudged === undefined ? null : ago(seed.nudged),
    handedUpAt: seed.handedUp === undefined ? null : ago(seed.handedUp),
    handedUpReason: seed.handedUp === undefined ? null : "It can't decide the question",
    approvedByUserAt: null,
    mergedHead: seed.state === "accepted" ? "8e41d07" : null,
    receipts: [],
    evidence: seed.state === "accepted" ? "verified" : null,
    claimedAt: seed.claim === undefined ? null : ago(Math.max(1, seed.minutes - 10)),
    blockedOn: (seed.blocked?.on ?? []).map((id) => TaskId.make(id)),
    blockedReason: seed.blocked?.reason ?? null,
    blockedAt: seed.blocked === undefined ? null : ago(Math.max(1, seed.minutes - 5)),
    startedAt: ago(seed.minutes),
    endedAt: null,
  });

const ref = (sessionId: string, item: string) =>
  new ToolCallReference({
    hostId: LOCAL,
    sessionId: SessionId.make(sessionId),
    turnId: TurnId.make(`${sessionId}-t5`),
    itemId: item,
  });

/** B1's Claim (Paper C3): spec and tests pass, trace fails, a question for the user. */
export const B1_QUESTION = new ConstellationQuestion({
  id: "q-b1-overlap",
  to: "user",
  text: "May two leads overlap during a handover?",
  blocking: true,
});

const B1_ASKED = { attemptId: AttemptId.make("c1-B1-1"), question: B1_QUESTION };

const B1_CLAIM = new Claim({
  branch: "polaris/c1/b1",
  head: "3f9c2e1",
  commits: ["3f9c2e1", "a1b2c3d", "b2c3d4e", "c3d4e5f", "d4e5f60", "e5f6071"],
  receipts: [
    CheckReceipt.cases.Verified.make({ label: "bun run spec", item: ref("b1", "i-spec") }),
    CheckReceipt.cases.Verified.make({
      label: "bun test …/verification",
      item: ref("b1", "i-test"),
    }),
    CheckReceipt.cases.Reported.make({
      label: "trace validation",
      text: "handover.ndjson fails",
      command: "bun run spec:trace handover.ndjson",
      exitCode: 1,
    }),
  ],
  notDone: ["Trace for handover (needs B5)"],
  followups: [],
  questions: [B1_QUESTION],
  outsideArea: [],
  decisions: ["Counted promotions per Gate"],
  summary: "Seven of eight properties hold; the handover trace waits on B5.",
});

const C1_ID = "c1";

const LEAD = "lead-c1";

const F = "F · Updates";

/** A parent F two levels deep: F1 holds F1a and F1b; F2 is blocked by F1b, F3 on the Lead. */
const UPDATES = [
  task({ id: "F", title: "Update feed and updater", group: F }),
  task({ id: "F1", title: "Signed update feed", group: F, parent: "F" }),
  task({ id: "F1a", title: "Feed schema", group: F, parent: "F1" }),
  task({ id: "F1b", title: "Sign and serve the feed", group: F, parent: "F1" }),
  task({ id: "F2", title: "Updater polls the feed", group: F, parent: "F" }),
  task({ id: "F3", title: "Release notes in the updater", group: F, parent: "F" }),
];

const C1_TASKS = [
  task({ id: "A1", title: "Constellation events and stream", group: "A · Events and decider" }),
  task({ id: "A2", title: "Decider and projections", group: "A · Events and decider" }),
  task({
    id: "G1",
    title: "Engine merged to main",
    kind: "gate",
    deps: ["A1", "A2"],
    group: "A · Events and decider",
  }),
  task({ id: "B1", title: "Quint properties", deps: ["G1"], group: "B · Spec and tools" }),
  task({
    id: "B2",
    title: "Lead and worker MCP tools",
    deps: ["G1"],
    area: ["apps/daemon/src/mcp/**"],
    group: "B · Spec and tools",
  }),
  task({
    id: "B3",
    title: "Tool eval on the bench harness",
    deps: ["G1"],
    group: "B · Spec and tools",
  }),
  task({ id: "B4", title: "Streamable-HTTP endpoint", deps: ["G1"], group: "B · Spec and tools" }),
  task({
    id: "B5",
    title: "Trace validation for handover",
    deps: ["G1"],
    group: "B · Spec and tools",
  }),
  task({
    id: "G2",
    title: "Spec and tools merged",
    kind: "gate",
    deps: ["B1", "B2", "B3", "B4", "B5"],
    group: "B · Spec and tools",
  }),
  ...UPDATES,
];

const c1Attempt = (t: string, s: string, state: Attempt["state"], minutes: number) =>
  attempt({ constellation: C1_ID, task: t, session: s, lead: LEAD, state, minutes });

const c1Blocked = (t: string, minutes: number, on: ReadonlyArray<string>, reason: string) =>
  attempt({
    constellation: C1_ID,
    task: t,
    session: t.toLowerCase(),
    lead: LEAD,
    state: "blocked",
    minutes,
    blocked: { on, reason },
  });

const C1_ATTEMPTS = [
  c1Attempt("A1", "a1", "accepted", 180),
  c1Attempt("A2", "a2", "accepted", 170),
  c1Attempt("G1", LEAD, "accepted", 90),
  attempt({
    constellation: C1_ID,
    task: "B1",
    session: "b1",
    lead: LEAD,
    state: "review",
    minutes: 41,
    claim: B1_CLAIM,
  }),
  c1Attempt("B2", "b2", "working", 31),
  c1Attempt("B3", "b3", "working", 18),
  attempt({
    constellation: C1_ID,
    task: "B4",
    session: "b4",
    lead: LEAD,
    state: "review",
    minutes: 52,
    host: DEVBOX,
  }),
  attempt({
    constellation: C1_ID,
    task: "B5",
    session: "b5",
    lead: LEAD,
    state: "working",
    minutes: 26,
    nudged: 8,
  }),
  c1Attempt("F1a", "f1a", "accepted", 60),
  c1Attempt("F1b", "f1b", "working", 24),
  c1Blocked("F2", 20, ["F1b"], "Needs the signed feed URL to poll"),
  c1Blocked("F3", 16, [], "Markdown or the site's MDX for the notes?"),
];

const projection = (
  id: string,
  state: TaskState,
  extra: Partial<{ stale: boolean; branchFetched: boolean }> = {}
) =>
  new TaskProjection({
    taskId: TaskId.make(id),
    state,
    latestAttemptId: null,
    blockedBy: [],
    gatePromoted: false,
    stale: extra.stale ?? false,
    branchFetched: extra.branchFetched ?? true,
    liveness: null,
  });

const settings = new ConstellationSettings({
  branchPrefix: "polaris",
  transfer: "bundle",
  defaults: null,
  backend: null,
  ui: null,
});

/** "Constellations v1": the B row of C1 with B1's question waiting on the user. */
export const C1: ConstellationView = {
  constellation: new Constellation({
    id: ConstellationId.make(C1_ID),
    workspaceId: POLARIS,
    hostId: LOCAL,
    leadSessionId: SessionId.make(LEAD),
    name: "Constellations v1",
    state: "running",
    revision: 37,
    settings,
    tasks: C1_TASKS,
    attempts: C1_ATTEMPTS,
    pendingNotifications: [
      new ConstellationNotification({
        id: "n-b1-q",
        item: NotificationItem.cases.Question.make(B1_ASKED),
        queuedAt: ago(3),
      }),
    ],
    openQuestions: [new OpenQuestion({ ...B1_ASKED, askedAt: ago(3) })],
    createdAt: ago(120),
    updatedAt: ago(1),
  }),
  projections: [
    projection("A1", "done"),
    projection("A2", "done"),
    projection("G1", "done"),
    projection("B1", "review"),
    projection("B2", "working"),
    projection("B3", "working"),
    projection("B4", "review", { branchFetched: false }),
    projection("B5", "working"),
    projection("G2", "waiting"),
    projection("F", "working"),
    projection("F1", "working"),
    projection("F1a", "done"),
    projection("F1b", "working"),
    projection("F2", "blocked"),
    projection("F3", "blocked"),
  ],
};

const C2_ID = "c2";

const LEAD2 = "lead-c2";

/** "Bench leases": L2 waits on an approval, L1 is near its context limit (Paper C5). */
export const C2: ConstellationView = {
  constellation: new Constellation({
    id: ConstellationId.make(C2_ID),
    workspaceId: POLARIS,
    hostId: LOCAL,
    leadSessionId: SessionId.make(LEAD2),
    name: "Bench leases",
    state: "running",
    revision: 12,
    settings,
    tasks: [
      task({ id: "L1", title: "Lease stream", group: "L · Leases" }),
      task({ id: "L2", title: "Daemon restart keeps leases", group: "L · Leases" }),
      task({ id: "L3", title: "polaris lease wrapper", group: "L · Leases" }),
    ],
    attempts: [
      attempt({
        constellation: C2_ID,
        task: "L1",
        session: "l1",
        lead: LEAD2,
        state: "working",
        minutes: 35,
      }),
      attempt({
        constellation: C2_ID,
        task: "L2",
        session: "l2",
        lead: LEAD2,
        state: "working",
        minutes: 20,
      }),
      attempt({
        constellation: C2_ID,
        task: "L3",
        session: "l3",
        lead: LEAD2,
        state: "working",
        minutes: 12,
      }),
    ],
    pendingNotifications: [],
    createdAt: ago(40),
    updatedAt: ago(1),
  }),
  projections: [
    projection("L1", "working"),
    projection("L2", "working"),
    projection("L3", "working"),
  ],
};

const C3_ID = "c3";

const LEAD3 = "lead-c3";

const c3Attempt = (t: string, state: Attempt["state"], minutes: number) =>
  attempt({ constellation: C3_ID, task: t, session: t, lead: LEAD3, state, minutes });

/** "Release polish": slug ids in lowercase groups, as Leads name them; one stopped silently. */
export const C3: ConstellationView = {
  constellation: new Constellation({
    id: ConstellationId.make(C3_ID),
    workspaceId: POLARIS,
    hostId: LOCAL,
    leadSessionId: SessionId.make(LEAD3),
    name: "Release polish",
    state: "running",
    revision: 9,
    settings,
    tasks: [
      task({ id: "handoff-hardening", title: "Harden the handoff summary", group: "daemon" }),
      task({
        id: "worktree-setup-retry-on-reconnect",
        title: "Retry setup on reconnect",
        group: "daemon",
      }),
      task({ id: "email-validator", title: "Validate the download email", group: "desktop" }),
      task({ id: "sidebar-groups", title: "Group the sidebar by task", group: "desktop" }),
      task({ id: "tab-lanes", title: "Fit the id lane", group: "desktop" }),
    ],
    attempts: [
      c3Attempt("handoff-hardening", "working", 22),
      attempt({
        constellation: C3_ID,
        task: "worktree-setup-retry-on-reconnect",
        session: "worktree-setup-retry-on-reconnect",
        lead: LEAD3,
        state: "working",
        minutes: 14,
        nudged: 6,
      }),
      c3Attempt("email-validator", "review", 30),
      c3Attempt("sidebar-groups", "accepted", 90),
      c3Attempt("tab-lanes", "accepted", 70),
    ],
    pendingNotifications: [],
    createdAt: ago(100),
    updatedAt: ago(1),
  }),
  projections: [
    projection("handoff-hardening", "working"),
    projection("worktree-setup-retry-on-reconnect", "working"),
    projection("email-validator", "review"),
    projection("sidebar-groups", "done"),
    projection("tab-lanes", "done"),
  ],
};

export const VIEWS = { local: [C1, C2, C3] } as const;

const LOCAL_ENTRIES: ReadonlyArray<SessionEntry> = [
  entry(
    session({
      id: LEAD,
      harness: "claude",
      title: "Constellations v1 lead",
      state: "working",
      minutes: 120,
      context: 0.58,
    })
  ),
  entry(
    session({
      id: "a1",
      harness: "codex",
      title: "A1 · Constellation events and stream",
      state: "idle",
      minutes: 180,
    })
  ),
  entry(
    session({
      id: "a2",
      harness: "codex",
      title: "A2 · Decider and projections",
      state: "idle",
      minutes: 170,
    })
  ),
  entry(
    session({
      id: "b1",
      harness: "codex",
      title: "B1 · Quint properties",
      state: "idle",
      minutes: 41,
    })
  ),
  entry(
    session({
      id: "b2",
      harness: "codex",
      title: "B2 · Lead and worker MCP tools",
      state: "working",
      minutes: 31,
      context: 0.61,
    })
  ),
  entry(
    session({
      id: "b3",
      harness: "codex",
      title: "B3 · Tool eval on the bench harness",
      state: "working",
      minutes: 18,
      context: 0.48,
    })
  ),
  entry(
    session({
      id: "b5",
      harness: "codex",
      title: "B5 · Trace validation for handover",
      state: "idle",
      minutes: 26,
    })
  ),
  ...(
    [
      ["f1a", "F1a · Feed schema", "idle", 60],
      ["f1b", "F1b · Sign and serve the feed", "working", 24],
      ["f2", "F2 · Updater polls the feed", "idle", 20],
      ["f3", "F3 · Release notes in the updater", "idle", 16],
    ] as const
  ).map(([id, title, state, minutes]) =>
    entry(session({ id, harness: "codex", title, state, minutes }))
  ),
  entry(
    session({
      id: LEAD2,
      harness: "codex",
      title: "Bench leases lead",
      state: "idle",
      minutes: 40,
      context: 0.4,
    })
  ),
  entry(
    session({
      id: "l1",
      harness: "codex",
      title: "L1 · Lease stream",
      state: "working",
      minutes: 35,
      context: 0.92,
    })
  ),
  entry(
    session({
      id: "l2",
      harness: "codex",
      title: "L2 · Daemon restart keeps leases",
      state: "needs-you",
      minutes: 20,
    }),
    [approval("l2", "systemctl --user restart polaris", 1)]
  ),
  entry(
    session({
      id: "l3",
      harness: "codex",
      title: "L3 · polaris lease wrapper",
      state: "working",
      minutes: 12,
    })
  ),
  entry(
    session({
      id: LEAD3,
      harness: "claude",
      title: "Release polish lead",
      state: "working",
      minutes: 100,
      context: 0.3,
    })
  ),
  ...(
    [
      ["handoff-hardening", "working", 22],
      ["worktree-setup-retry-on-reconnect", "idle", 14],
      ["email-validator", "idle", 30],
      ["sidebar-groups", "idle", 90],
      ["tab-lanes", "idle", 70],
    ] as const
  ).map(([id, state, minutes]) =>
    entry(session({ id, harness: "claude", title: id, state, minutes }))
  ),
  entry(
    session({
      id: "glossary",
      harness: "claude",
      title: "Glossary first pass",
      state: "dormant",
      minutes: 1440,
    })
  ),
];

const model = (
  workspaces: ReadonlyArray<Workspace>,
  entries: ReadonlyArray<SessionEntry>
): HostModel => ({
  ...modelFromSnapshot({ sequence: Sequence.make(40), workspaces, worktrees: [], sessions: [] }),
  sessions: new Map(entries.map((e) => [e.session.id, e])),
  synchronized: true,
});

const polaris = new Workspace({
  id: POLARIS,
  path: "/Users/lucas/code/polaris",
  name: "polaris",
  isGitRepo: true,
  worktreeRoot: "/Users/lucas/code/polaris.worktrees",
  hidden: false,
  registeredAt: ago(60 * 24 * 30),
});

/** This Mac's worker slots are full: B3 waits in the `__workers` queue (C1-M). */
const localModel: HostModel = {
  ...model([polaris], LOCAL_ENTRIES),
  resources: {
    ...resourcesFromSnapshot(),
    queued: new Map([
      ["slot-b3", { resource: WORKER_SLOTS, sessionId: "b3", attemptId: "c1-B3-1", since: ago(2) }],
    ]),
  },
};

export const MODELS = {
  local: localModel,
  devbox: model(
    [polaris],
    [
      entry(
        session({
          id: "b4",
          harness: "codex",
          title: "B4 · Streamable-HTTP endpoint",
          state: "idle",
          minutes: 52,
        })
      ),
    ]
  ),
} satisfies Readonly<Record<string, HostModel>>;

export const LEAD_SESSION = { hostKey: "local", sessionId: SessionId.make(LEAD) } as const;

export const LEAD3_SESSION = { hostKey: "local", sessionId: SessionId.make(LEAD3) } as const;

export const WORKER_B1 = { hostKey: "local", sessionId: SessionId.make("b1") } as const;

/** B6's worktree setup failed on devbox before its first Attempt (C1-G2): Needs you shows it. */
export const withSetupFailure = () => {
  const devbox = MODELS.devbox;
  const b4 = devbox.sessions.get("b4");
  const b5 = C1.constellation.tasks.find((t) => t.id === "B5");

  if (b4 === undefined || b5 === undefined) throw new Error("b4 and B5 are in the fixtures");

  const run = new WorktreeSetupRun({
    id: "d:setup:1",
    constellationId: C1.constellation.id,
    taskId: TaskId.make("B6"),
    command: "bun install",
    cwd: "/home/lucas/polaris.worktrees/B6",
    status: "failed",
    output: "error: lockfile had changes",
    exitCode: 1,
    startedAt: ago(4),
    endedAt: ago(3),
  });

  const b6 = {
    ...b4,
    session: {
      ...asPlain(b4.session),
      id: SessionId.make("b6"),
      title: "B6 · Lease bench and smoke",
      state: "failed" as const,
      lastError: "Worktree setup failed: bun install. Fix setup and dispatch again.",
      worktreeSetup: run,
    },
  };

  const models = {
    ...MODELS,
    devbox: { ...devbox, sessions: new Map([...devbox.sessions, ["b6", b6]]) },
  };

  const view: ConstellationView = {
    ...C1,
    constellation: {
      ...C1.constellation,
      tasks: [
        ...C1.constellation.tasks,
        { ...asPlain(b5), id: TaskId.make("B6"), title: "Lease bench and smoke" },
      ],
    },
  };

  return { models, view, views: { local: [view, C2] } };
};
