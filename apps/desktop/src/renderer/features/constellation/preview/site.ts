/**
 * `#constellation/site`: the marketing site's shot, on an invented team and repository
 * (acme's billing-api on a laptop and a build box), so no real names reach the site.
 */
import {
  AgentSession,
  Attempt,
  AttemptId,
  Capability,
  CheckReceipt,
  Claim,
  ConstellationId,
  ConstellationNotification,
  ConstellationQuestion,
  ConstellationSettings,
  constellationSummaryOf,
  ContextUsage,
  HarnessSelection,
  HostId,
  NotificationItem,
  OpenQuestion,
  Sequence,
  SessionId,
  ToolCallReference,
  Turn,
  TurnId,
  TurnItem,
  type TurnStatus,
  WorkerActivity,
  WorkerLiveness,
  Workspace,
  WorkspaceId,
  Worktree,
  WorktreeId,
} from "@polaris/protocol";
import type { HostView } from "../../../../shared/api.ts";
import { modelFromSnapshot } from "../../../store/hostModel.ts";
import type { SessionModel, TurnView } from "../../../store/sessionModel.ts";
import { type AppState, initialState, sessionKey } from "../../../store/store.ts";
import type { ConstellationRecord, WorkerFacts } from "../model/index.ts";
import { merged, startedRecord } from "../model/fold.ts";
import { attempt, constellationOf, task } from "./graph.ts";
import { session } from "./sessions.ts";

const I = TurnItem.cases;

const HOME = "/Users/sam";

const LAPTOP = HostId.make("h-laptop");

const BUILD_BOX = HostId.make("h-build-box");

const STAGING = HostId.make("h-staging-vm");

export const SITE_WORKSPACE = WorkspaceId.make("w-billing-api");

export const SITE_LEAD = SessionId.make("s-billing-lead");

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const host = (key: string, label: string, hostId: HostId): HostView => ({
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
    since: Date.now() - 120_000,
    nextAttemptAt: null,
    host: {
      hostId,
      hostname: key,
      platform: key === "local" ? "darwin-arm64" : "linux-x64",
      daemonVersion: "0.0.0",
      homeDir: key === "local" ? HOME : "/home/sam",
      startedAt: "2026-11-29T00:00:00.000Z",
    },
    capabilities: Capability.literals,
    epoch: 1,
    latencyMs: null,
    lastSeenAt: null,
  },
});

const HOSTS = [
  host("local", "Laptop", LAPTOP),
  host("build-box", "build-box", BUILD_BOX),
  host("staging-vm", "staging VM", STAGING),
];

const space = (id: string, name: string, root = `${HOME}/code`) =>
  new Workspace({
    id: WorkspaceId.make(id),
    path: `${root}/${name}`,
    name,
    isGitRepo: true,
    worktreeRoot: `${root}/${name}.worktrees`,
    hidden: false,
    registeredAt: "2026-11-02T09:00:00.000Z",
  });

const billing = space("w-billing-api", "billing-api");

const worktree = new Worktree({
  id: WorktreeId.make("wt-billing-main"),
  workspaceId: SITE_WORKSPACE,
  path: billing.path,
  branch: "main",
  head: "b7c41e0",
  createdBySessionId: null,
  isMain: true,
});

const BRANCHES = "acme/usage-billing";

const worker = (taskId: string) => SessionId.make(`s-billing-${taskId.toLowerCase()}`);

const usage = (percent: number) =>
  new ContextUsage({ usedTokens: percent * 2000, windowTokens: 200_000 });

const sessionOf = (id: SessionId, patch: Partial<AgentSession>) =>
  session(id, {
    workspaceId: SITE_WORKSPACE,
    cwd: billing.path,
    worktreeId: worktree.id,
    ...patch,
  });

const leadSession = sessionOf(SITE_LEAD, {
  harness: "claude",
  model: "opus",
  title: "Usage-based billing lead",
  turnCount: 2,
  contextUsage: usage(34),
  createdAt: ago(190),
});

/** Task id, title, Harness, session state, context percent. */
const WORKERS: ReadonlyArray<
  readonly [string, string, "claude" | "codex", AgentSession["state"], number]
> = [
  ["A1", "Usage events and schema", "codex", "idle", 38],
  ["A2", "Meter aggregation job", "codex", "idle", 45],
  ["B1", "Tiered pricing calculator", "codex", "idle", 52],
  ["B2", "Invoice line items", "codex", "working", 41],
  ["B3", "Proration for mid-cycle changes", "claude", "working", 36],
  ["C1", "Pricing page tiers", "claude", "working", 29],
];

const workerSessions = WORKERS.map(([id, title, harness, state, percent]) =>
  sessionOf(worker(id), {
    harness,
    model: harness === "claude" ? "opus" : "gpt-6.1-sol",
    title: `${id} · ${title}`,
    state,
    contextUsage: usage(percent),
  })
);

const METERING = "A · Metering";

const INVOICING = "B · Invoicing";

const CHECKOUT = "C · Checkout";

const tasks = [
  task({
    id: "A1",
    title: "Usage events and schema",
    group: METERING,
    area: ["src/metering/events/**"],
  }),
  task({
    id: "A2",
    title: "Meter aggregation job",
    group: METERING,
    deps: ["A1"],
    area: ["src/metering/jobs/**"],
  }),
  task({
    id: "B1",
    title: "Tiered pricing calculator",
    group: INVOICING,
    deps: ["A2"],
    area: ["src/invoicing/tiers/**"],
  }),
  task({
    id: "B2",
    title: "Invoice line items for metered usage",
    group: INVOICING,
    deps: ["A2"],
    area: ["src/invoicing/lines/**"],
  }),
  task({
    id: "B3",
    title: "Proration for mid-cycle plan changes",
    group: INVOICING,
    deps: ["B1"],
    area: ["src/invoicing/proration/**"],
  }),
  task({ id: "C1", title: "Pricing page tiers", group: CHECKOUT, ui: true, deps: ["B1"] }),
  task({
    id: "C2",
    title: "Usage chart in account settings",
    group: CHECKOUT,
    ui: true,
    deps: ["A2", "B2"],
  }),
  task({
    id: "G",
    title: "Ready for beta",
    kind: "gate",
    deps: ["B1", "B2", "B3", "C1", "C2"],
  }),
];

const ref = (taskId: string, item: string) =>
  new ToolCallReference({
    hostId: LAPTOP,
    sessionId: worker(taskId),
    turnId: TurnId.make(`t-${taskId}`),
    itemId: item,
  });

const verified = (taskId: string, label: string, item: string) =>
  CheckReceipt.cases.Verified.make({ label, item: ref(taskId, item) });

const b1Claim = new Claim({
  branch: `${BRANCHES}/B1-tiers`,
  head: "4d81a3f20",
  commits: ["4d81a3f", "9be0c12", "e17f5a4"],
  receipts: [verified("B1", "tests", "i-b1-tests"), verified("B1", "types", "i-b1-types")],
  notDone: [],
  followups: ["Volume discounts above 10M events (BILL-151)"],
  questions: [],
  outsideArea: [],
  decisions: ["Tiers are graduated, not volume: each band bills at its own rate"],
  summary: "Graduated tiers from the plan's price table, with tests at every band edge.",
});

/** The fixture builder's Attempt, moved onto billing-api's Hosts, branches and worktrees. */
const placed = (a: Attempt, host: HostId = LAPTOP) =>
  new Attempt(
    merged(a, {
      by: SITE_LEAD,
      sessionId: worker(a.taskId),
      hostId: host,
      worktree: `${billing.worktreeRoot}/usage-billing/${a.taskId}`,
      branch: `${BRANCHES}/${a.taskId}`,
      base: "b7c41e0a9",
    })
  );

const attempts = [
  placed(
    attempt({
      taskId: "A1",
      state: "accepted",
      minutes: 170,
      mergedHead: "a1c0de7",
      evidence: "verified",
    })
  ),
  placed(
    attempt({
      taskId: "A2",
      state: "accepted",
      minutes: 130,
      mergedHead: "a2f00d3",
      evidence: "verified",
    }),
    BUILD_BOX
  ),
  placed(attempt({ taskId: "B1", state: "review", minutes: 48, claim: b1Claim })),
  placed(attempt({ taskId: "B2", state: "working", minutes: 26 }), BUILD_BOX),
  placed(attempt({ taskId: "B3", state: "working", minutes: 19 })),
  placed(attempt({ taskId: "C1", state: "working", minutes: 14 })),
];

const B3_QUESTION = new ConstellationQuestion({
  id: "q-b3",
  to: "user",
  text: "When a customer downgrades mid-cycle, credit the unused days now or on the next invoice?",
  blocking: true,
});

const note = (id: string, item: NotificationItem, minutes: number) =>
  new ConstellationNotification({ id, item, queuedAt: ago(minutes) });

const DIGEST = [
  note(
    "n-b1",
    NotificationItem.cases.Settled.make({ attemptId: AttemptId.make("att-B1-1"), state: "review" }),
    4
  ),
  note(
    "n-q-b3",
    NotificationItem.cases.Question.make({
      attemptId: AttemptId.make("att-B3-1"),
      question: B3_QUESTION,
    }),
    3
  ),
];

const codex = new HarnessSelection({ harness: "codex", model: "gpt-6.1-sol", effort: "high" });

const claude = new HarnessSelection({ harness: "claude", model: "opus", effort: "high" });

const DIGEST_TURN = "t-billing-digest";

/** B2 on build-box, running the invoicing tests for 2 minutes. */
const b2Liveness = () =>
  new WorkerLiveness({
    current: new WorkerActivity({
      itemId: "i-b2-tests",
      turnId: TurnId.make("t-B2"),
      command: "bun test src/invoicing/lines",
      startedAt: Date.now() - 2 * 60_000,
    }),
    lastOutputAt: Date.now() - 15_000,
    contextPercent: 41,
    queuedInput: 0,
  });

export const siteRecord = (): ConstellationRecord => {
  const base = startedRecord(
    constellationOf({
      id: ConstellationId.make("c-usage-billing"),
      workspaceId: SITE_WORKSPACE,
      hostId: LAPTOP,
      leadSessionId: SITE_LEAD,
      name: "Usage-based billing",
      revision: 21,
      settings: new ConstellationSettings({
        branchPrefix: BRANCHES,
        transfer: "bundle",
        defaults: null,
        backend: codex,
        ui: claude,
      }),
      tasks,
      attempts,
      pendingNotifications: [],
      openQuestions: [
        new OpenQuestion({
          attemptId: AttemptId.make("att-B3-1"),
          question: B3_QUESTION,
          askedAt: ago(3),
        }),
      ],
      createdAt: ago(200),
    }),
    60
  );

  return {
    ...base,
    projections: base.projections.map((p) =>
      p.taskId === "B2" ? merged(p, { liveness: b2Liveness() }) : p
    ),
    digests: [
      {
        turnId: TurnId.make(DIGEST_TURN),
        leadSessionId: SITE_LEAD,
        revision: 20,
        at: ago(3),
        items: DIGEST,
      },
    ],
  };
};

const turn = (
  id: string,
  index: number,
  prompt: string,
  status: TurnStatus,
  minutes: number
): Turn =>
  new Turn({
    id: TurnId.make(id),
    sessionId: SITE_LEAD,
    index,
    prompt,
    attachments: [],
    model: null,
    effort: null,
    status,
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: ago(minutes),
    endedAt: status === "working" ? null : ago(minutes - 1),
  });

const view = (t: Turn, items: ReadonlyArray<TurnItem>): TurnView => ({
  turn: t,
  items,
  live: new Map(),
  subagents: [],
});

const command = (id: string, text: string, exitCode: number | null, output = "") =>
  I.CommandExecution.make({
    id,
    command: text,
    cwd: billing.path,
    output,
    exitCode,
    status: exitCode === null ? "running" : "completed",
  });

const leadModel = (): SessionModel => ({
  sequence: Sequence.make(50),
  synchronized: true,
  session: leadSession,
  pendingApprovals: [],
  turns: [
    view(
      turn(
        "t-billing-0",
        0,
        "Plan usage-based billing from BILL-142: meter API calls, bill them in tiers, and show customers their usage. Nothing merges without review.",
        "completed",
        190
      ),
      [
        I.AssistantMessage.make({
          id: "m0",
          text: "Eight tasks in three groups. Metering goes first, since invoicing and the usage chart both read the meter. B2 runs on build-box, where the test database lives.",
        }),
      ]
    ),
    view(turn(DIGEST_TURN, 1, "Usage-based billing · 2 updates for the lead", "working", 3), [
      I.Reasoning.make({ id: "r1", text: "", startedAt: ago(3), endedAt: ago(3) }),
      I.AssistantMessage.make({
        id: "m1",
        text: "B1's tiers pass at every band edge, so I'm reviewing its Claim now. B3 asked you how downgrades are credited; proration waits on that answer.",
      }),
      command(
        "c1a",
        "git diff --stat b7c41e0..4d81a3f",
        0,
        " 6 files changed, 412 insertions(+)\n"
      ),
      command("c1b", "bun test src/invoicing/tiers", null),
    ]),
  ],
});

/** B1's worker, its Claim's checks run in its one Turn. */
const b1Model = (): SessionModel => ({
  sequence: Sequence.make(40),
  synchronized: true,
  session: workerSessions.find((s) => s.id === worker("B1")) ?? leadSession,
  pendingApprovals: [],
  turns: [],
});

export const SITE_SIGNALS: Map<string, Partial<WorkerFacts>> = new Map([
  [
    "att-C1-1",
    {
      subagents: [
        {
          id: "sa-c1",
          title: "Read the pricing page's tier cards",
          agent: "Explore",
          since: ago(2),
        },
      ],
    },
  ],
  [
    "att-B3-1",
    { activity: { kind: "command", text: "bun test src/invoicing/proration", since: ago(1) } },
  ],
]);

export const SITE_RECEIPTS = new Map([
  ["i-b1-tests", { command: "bun test src/invoicing/tiers", exitCode: 0 }],
  ["i-b1-types", { command: "bun run typecheck", exitCode: 0 }],
]);

const entries = (sessions: ReadonlyArray<AgentSession>) =>
  sessions.map((s) => ({ session: s, pendingApprovals: [], lastTurnPreview: null, subagents: [] }));

const hostModel = (
  workspaces: ReadonlyArray<Workspace>,
  sessions: ReadonlyArray<AgentSession>,
  worktrees: ReadonlyArray<Worktree> = []
) => ({
  ...modelFromSnapshot({
    sequence: Sequence.make(90),
    workspaces: [...workspaces],
    worktrees: [...worktrees],
    sessions: entries(sessions),
  }),
  synchronized: true,
});

const onBuildBox = new Set(["A2", "B2"].map(worker));

export const siteState = (record: ConstellationRecord): AppState => {
  const open = [leadModel(), b1Model()];

  return {
    ...initialState,
    hosts: HOSTS,
    hostModels: {
      local: hostModel(
        [space("w-acme-web", "acme-web"), billing, space("w-mobile-app", "mobile-app")],
        [leadSession, ...workerSessions.filter((s) => !onBuildBox.has(s.id))],
        [worktree]
      ),
      "build-box": hostModel(
        [space("w-data-pipeline", "data-pipeline", "/home/sam/src")],
        workerSessions.filter((s) => onBuildBox.has(s.id))
      ),
      "staging-vm": hostModel([space("w-infra", "infra", "/home/sam/src")], []),
    },
    sessions: Object.fromEntries(
      open.flatMap((m) => (m.session === null ? [] : [[sessionKey("local", m.session.id), m]]))
    ),
    constellations: {
      local: {
        listed: new Map([[record.constellation.id, constellationSummaryOf(record.constellation)]]),
        byId: new Map([[record.constellation.id, record]]),
      },
    },
  };
};
