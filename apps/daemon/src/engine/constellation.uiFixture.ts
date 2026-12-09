/**
 * A real store for screenshots of the Constellation tab against the live Daemon: a Workspace,
 * a Lead and workers, and one graph in every state (B4's worktree setup failed before its first
 * Attempt). Run between Daemons on a temporary home.
 *
 *   bun apps/daemon/src/engine/constellation.uiFixture.ts <home> <workspace path> [--handed-up] [--large]
 */
import { join } from "node:path";
import {
  AgentSession,
  Attempt,
  AttemptCause,
  AttemptId,
  CheckReceipt,
  Claim,
  Constellation,
  ConstellationId,
  ConstellationSettings,
  DomainEvent,
  type HarnessKind,
  type SessionId,
  SessionId as Sid,
  Task,
  TaskId,
  Workspace,
  WorkspaceId,
  WorktreeSetupRun,
} from "@polaris/protocol";
import { Effect } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { loadHostInfo } from "../transport/hostInfo.ts";

const E = DomainEvent.cases;

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

const session = (
  workspace: Workspace,
  id: string,
  title: string,
  harness: HarnessKind,
  model: string,
  cwd: string = workspace.path
) =>
  new AgentSession({
    id: Sid.make(id),
    workspaceId: workspace.id,
    harness,
    title,
    cwd,
    worktreeId: null,
    state: "idle",
    permissionMode: "auto-edits",
    model,
    effort: "high",
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 0,
    contextUsage: null,
    lastError: null,
    createdAt: at(90),
    updatedAt: at(1),
  });

const task = (
  id: string,
  title: string,
  group: string,
  deps: ReadonlyArray<string> = [],
  kind: "task" | "gate" = "task"
) =>
  new Task({
    id: TaskId.make(id),
    title,
    kind,
    deps: deps.map((d) => TaskId.make(d)),
    area: [],
    brief: `Do ${title.toLowerCase()}.`,
    criteria: [],
    suggested: null,
    group,
    revision: 0,
    canceled: false,
  });

/** Five more groups of 22 Tasks after G1 (110 in all): the first accepted, a few working. */
const LARGE_GROUPS = ["C · Ledger", "D · Reporting", "E · Transport", "F · Desktop", "H · Docs"];

const largeTasks = () =>
  LARGE_GROUPS.flatMap((group, g) =>
    Array.from({ length: 22 }, (_, n) => {
      const id = `${group[0]}${n + 1}`;

      return { id, task: task(id, `${group.slice(4)} step ${n + 1}`, group, ["G1"]), g, n };
    })
  );

/**
 * `handedUp` hands B1's Claim up to the user, for Mission Control's nested worker rows; `large`
 * adds 110 Tasks, for the Lead preview at scale (ENG-1360).
 */
export const seedUiConstellation = Effect.fnUntraced(function* (
  home: string,
  path: string,
  handedUp = false,
  large = false
) {
  const store = yield* EventStore;
  const { hostId } = yield* loadHostInfo(home);

  const workspace = new Workspace({
    id: WorkspaceId.make("w-ui"),
    path,
    name: "polaris",
    isGitRepo: true,
    worktreeRoot: `${path}.worktrees`,
    hidden: false,
    registeredAt: at(120),
  });

  const lead = session(workspace, "s-ui-lead", "Constellations v1 lead", "claude", "opus");

  const workers = {
    A1: session(workspace, "s-ui-a1", "A1 · Events", "codex", "gpt-6.1-sol"),
    A2: session(workspace, "s-ui-a2", "A2 · Decider", "codex", "gpt-6.1-sol"),
    B1: session(workspace, "s-ui-b1", "B1 · Quint properties", "codex", "gpt-6.1-sol"),
    B2: session(workspace, "s-ui-b2", "B2 · MCP tools", "codex", "gpt-6.1-sol"),
    B3: session(workspace, "s-ui-b3", "B3 · Tab", "claude", "opus"),
    B4: session(
      workspace,
      "s-ui-b4",
      "B4 · Streamable-HTTP endpoint",
      "codex",
      "gpt-6.1-sol",
      `${path}.worktrees/B4`
    ),
  };

  const id = ConstellationId.make("c-ui");
  const A = "A · Events and decider";
  const B = "B · Spec and tools";

  const tasks = [
    task("A1", "Constellation events and stream", A),
    task("A2", "Decider and projections", A, ["A1"]),
    task("G1", "Engine merged to main", A, ["A1", "A2"], "gate"),
    task("B1", "Quint properties", B, ["G1"]),
    task("B2", "Lead and worker MCP tools", B, ["G1"]),
    task("B3", "Constellation tab", B, ["G1"]),
    task("B4", "Streamable-HTTP endpoint", B, ["G1"]),
    task("G2", "Spec and tools merged", B, ["B1", "B2", "B3", "B4"], "gate"),
    ...(large ? largeTasks().map((t) => t.task) : []),
  ];

  const attempt = (taskId: string, sessionId: SessionId, minutes: number) =>
    new Attempt({
      id: AttemptId.make(`${taskId}-1`),
      taskId: TaskId.make(taskId),
      revision: 0,
      cause: AttemptCause.cases.Initial.make({}),
      by: lead.id,
      sessionId,
      hostId,
      worktree: `${path}.worktrees/c-ui/${taskId}`,
      branch: `polaris/c-ui/${taskId}`,
      base: "base",
      state: "working",
      claim: null,
      mergedHead: null,
      receipts: [],
      evidence: null,
      claimedAt: null,
      approvedByUserAt: null,
      handedUpAt: null,
      handedUpReason: null,
      nudgedAt: null,
      startedAt: at(minutes),
      endedAt: null,
    });

  const claim = (taskId: string, ok: boolean) =>
    new Claim({
      branch: `polaris/c-ui/${taskId}`,
      head: "3f9c2e1a77",
      commits: ["3f9c2e1"],
      receipts: [
        CheckReceipt.cases.Reported.make({
          label: "spec",
          text: "bun run spec",
          command: "bun run spec",
          exitCode: 0,
        }),
        CheckReceipt.cases.Reported.make({
          label: "trace",
          text: "trace validation",
          command: null,
          exitCode: ok ? 0 : 1,
        }),
      ],
      notDone: ok ? [] : ["Trace for handover"],
      followups: [],
      questions: [],
      outsideArea: [],
      decisions: [],
      summary: "Done.",
    });

  let revision = 0;
  const graph = { constellationId: id };
  const next = () => ++revision;

  const events: Array<DomainEvent> = [
    E.WorkspaceRegistered.make({ workspace }),
    E.SessionCreated.make({ session: lead }),
    ...Object.values(workers).map((s) => E.SessionCreated.make({ session: s })),
    E.ConstellationStarted.make({
      ...graph,
      revision: 0,
      constellation: new Constellation({
        id,
        workspaceId: workspace.id,
        hostId,
        leadSessionId: lead.id,
        name: "Constellations v1",
        state: "planning",
        revision: 0,
        settings: new ConstellationSettings({}),
        tasks: [],
        attempts: [],
        pendingNotifications: [],
        createdAt: at(80),
        updatedAt: at(80),
      }),
    }),
    ...tasks.map((t) => E.TaskDeclared.make({ ...graph, revision: next(), task: t })),
    E.ConstellationStateChanged.make({ ...graph, revision: next(), state: "running" }),
  ];

  const accept = (taskId: string, sessionId: SessionId, minutes: number) => {
    const a = attempt(taskId, sessionId, minutes);

    events.push(
      E.AttemptStarted.make({ ...graph, revision: next(), attempt: a }),
      E.AttemptClaimed.make({
        ...graph,
        revision: next(),
        attemptId: a.id,
        attemptRevision: 1,
        claim: claim(taskId, true),
      }),
      E.AttemptAccepted.make({
        ...graph,
        revision: next(),
        attemptId: a.id,
        attemptRevision: 2,
        mergedHead: "3f9c2e1a77",
        receipts: [
          CheckReceipt.cases.Reported.make({
            label: "test",
            text: "bun run test",
            command: "bun run test",
            exitCode: 0,
          }),
        ],
        evidence: "reported",
      })
    );
  };

  accept("A1", workers.A1.id, 80);
  accept("A2", workers.A2.id, 70);
  accept("G1", lead.id, 60);

  const b1 = attempt("B1", workers.B1.id, 41);

  events.push(
    E.AttemptStarted.make({ ...graph, revision: next(), attempt: b1 }),
    E.AttemptClaimed.make({
      ...graph,
      revision: next(),
      attemptId: b1.id,
      attemptRevision: 1,
      claim: claim("B1", false),
    }),
    ...(handedUp
      ? [
          E.ClaimHandedUp.make({
            ...graph,
            revision: next(),
            attemptId: b1.id,
            attemptRevision: 2,
            reason: "The Quint properties change the spec's contract.",
            at: at(5),
          }),
        ]
      : []),
    E.AttemptStarted.make({
      ...graph,
      revision: next(),
      attempt: attempt("B2", workers.B2.id, 31),
    }),
    E.AttemptStarted.make({
      ...graph,
      revision: next(),
      attempt: attempt("B3", workers.B3.id, 18),
    })
  );

  // Group g has 12 - 2g accepted Tasks, then g + 1 working; the rest wait.
  for (const t of large ? largeTasks() : []) {
    const done = 12 - 2 * t.g;
    const worker = t.n % 2 === 0 ? workers.B2.id : workers.B3.id;

    if (t.n < done) accept(t.id, worker, 50 - t.n);
    else if (t.n <= done + t.g)
      events.push(
        E.AttemptStarted.make({ ...graph, revision: next(), attempt: attempt(t.id, worker, 20) })
      );
  }

  const setup = (status: "running" | "failed") =>
    new WorktreeSetupRun({
      id: "ui-B4:setup:1",
      constellationId: id,
      taskId: TaskId.make("B4"),
      command: "bun install",
      cwd: workers.B4.cwd,
      status,
      output: status === "failed" ? "error: lockfile had changes, but lockfile is frozen\n" : "",
      exitCode: status === "failed" ? 1 : null,
      startedAt: at(3),
      endedAt: status === "failed" ? at(2) : null,
    });

  // Setup refuses before an Attempt exists: B4 has a failed run and a failed Session, no Attempt.
  events.push(
    E.SessionSetupChanged.make({ sessionId: workers.B4.id, setup: setup("running") }),
    E.SessionSetupChanged.make({ sessionId: workers.B4.id, setup: setup("failed") }),
    E.SessionStateChanged.make({
      sessionId: workers.B4.id,
      state: "failed",
      reason: "Worktree setup failed: bun install. Fix setup and dispatch again.",
    })
  );

  yield* store.commit({ commandId: null, decide: () => Effect.succeed(events) });

  return events.length;
});

if (import.meta.main) {
  const [home, path, ...flags] = process.argv.slice(2);

  if (home === undefined || path === undefined) throw new Error("supply <home> <workspace path>");

  console.log(
    await Effect.runPromise(
      seedUiConstellation(
        home,
        path,
        flags.includes("--handed-up"),
        flags.includes("--large")
      ).pipe(Effect.provide(EventStore.layerSqlite(join(home, "state.sqlite"))))
    )
  );
}
