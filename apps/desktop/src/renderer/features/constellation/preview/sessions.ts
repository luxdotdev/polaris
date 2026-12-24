/** The Lead's and workers' Agent Sessions for previews, with the Lead's and B1's Turns open. */
import {
  AgentSession,
  ContextUsage,
  type SessionId,
  Turn,
  TurnId,
  TurnItem,
  type TurnStatus,
  Workspace,
  Worktree,
  WorktreeId,
} from "@polaris/protocol";
import type { SessionModel, TurnView } from "../../../store/sessionModel.ts";
import { STEERED_DIGEST_OPENING } from "../model/index.ts";
import { LEAD, PREVIOUS_LEAD, WORKSPACE, worker } from "./graph.ts";

const I = TurnItem.cases;

const HOME = "/Users/lucas";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

export const workspace = new Workspace({
  id: WORKSPACE,
  path: `${HOME}/code/polaris`,
  name: "polaris",
  isGitRepo: true,
  worktreeRoot: `${HOME}/code/polaris.worktrees`,
  hidden: false,
  registeredAt: "2026-09-01T09:00:00.000Z",
});

export const worktree = new Worktree({
  id: WorktreeId.make("wt-main"),
  workspaceId: WORKSPACE,
  path: workspace.path,
  branch: "main",
  head: "8e41d07",
  createdBySessionId: null,
  isMain: true,
});

export const session = (id: SessionId, patch: Partial<AgentSession>) =>
  new AgentSession({
    id,
    workspaceId: WORKSPACE,
    harness: "codex",
    title: "",
    cwd: workspace.path,
    worktreeId: worktree.id,
    state: "working",
    permissionMode: "auto-edits",
    model: "gpt-6.1-sol",
    effort: "high",
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 1,
    contextUsage: null,
    lastError: null,
    createdAt: ago(60),
    updatedAt: ago(1),
    ...patch,
  });

const usage = (percent: number) =>
  new ContextUsage({ usedTokens: percent * 2000, windowTokens: 200_000 });

const LEAD_FIELDS: Partial<AgentSession> = {
  harness: "claude",
  model: "opus",
  title: "Constellations v1 lead",
  turnCount: 14,
  contextUsage: usage(58),
  createdAt: ago(120),
};

export const leadSession = session(LEAD, LEAD_FIELDS);

/** The Lead archived while its Constellation runs: leaderless. */
export const archivedLead = session(LEAD, { ...LEAD_FIELDS, state: "archived" });

const WORKERS: ReadonlyArray<readonly [string, string, AgentSession["state"], number]> = [
  ["A1", "Constellation events and stream", "idle", 30],
  ["A2", "Decider and projections", "idle", 40],
  ["B1", "Quint properties", "idle", 52],
  ["B2", "MCP tools", "working", 61],
  ["B3", "Tool eval", "working", 48],
  ["B4", "HTTP endpoint", "idle", 33],
  ["B5", "Trace validation", "idle", 71],
  ["handoff-hardening", "Handoff summary", "working", 44],
  ["worktree-setup-retry-on-reconnect", "Setup retry", "idle", 37],
  ["email-validator", "Download email", "idle", 29],
  ["sidebar-groups", "Sidebar groups", "idle", 35],
  ["blocked", "Blocked tasks", "working", 21],
];

export const workerSessions = WORKERS.map(([id, title, state, percent]) =>
  session(worker(id), { title: `${id} · ${title}`, state, contextUsage: usage(percent) })
);

export const previousLead = session(PREVIOUS_LEAD, {
  harness: "claude",
  model: "opus",
  title: "Constellations v1 lead (previous)",
  state: "archived",
  contextUsage: usage(94),
});

const turn = (
  sessionId: SessionId,
  id: string,
  index: number,
  prompt: string,
  status: TurnStatus,
  minutes: number
) =>
  new Turn({
    id: TurnId.make(id),
    sessionId,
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

const statusOf = (exitCode: number | null) => {
  if (exitCode === null) return "running";

  return exitCode === 0 ? "completed" : "failed";
};

const command = (id: string, text: string, exitCode: number | null, output = "") =>
  I.CommandExecution.make({
    id,
    command: text,
    cwd: workspace.path,
    output,
    exitCode,
    status: statusOf(exitCode),
  });

export const leadModel = (
  digestTurn = "t-lead-digest",
  digestStatus: TurnStatus = "working"
): SessionModel => ({
  // SAFETY: preview sequences only need to be numbers.
  sequence: 50 as SessionModel["sequence"],
  synchronized: true,
  session: leadSession,
  pendingApprovals: [],
  turns: [
    view(
      turn(
        LEAD,
        "t-lead-12",
        12,
        "Dispatch B and keep me posted on the bench lock.",
        "completed",
        60
      ),
      [
        I.AssistantMessage.make({
          id: "m12",
          text: "Dispatched B1–B5. B3 will wait on the bench lock that B2 holds.",
        }),
      ]
    ),
    view(
      turn(LEAD, digestTurn, 13, "Constellations v1 · 3 updates for the lead", digestStatus, 3),
      [
        I.Reasoning.make({ id: "r13", text: "", startedAt: ago(3), endedAt: ago(3) }),
        I.AssistantMessage.make({
          id: "m13",
          text: "B1's trace check fails on the handover log, which is B5's Task. I'll review B1 against its head, then restart B5 fresh with the failing trace as its brief. The lease proposal is yours to decide.",
        }),
        command(
          "c13a",
          "git log --oneline -1 3f9c2e1",
          0,
          "3f9c2e1 Quint properties for ENG-236\n"
        ),
        command("c13b", "bun run spec", 0, "8 properties checked\n"),
        command("c13c", "bun test apps/daemon/src/verification", null),
      ]
    ),
  ],
});

export const LATER_DIGEST_TURN = "t-lead-digest-2";

/** The Lead after a second digest: the first digest Turn has ended and folds. */
export const leadModelWithLaterDigest = (): SessionModel => {
  const base = leadModel("t-lead-digest", "completed");

  return {
    ...base,
    turns: [
      ...base.turns,
      view(
        turn(
          LEAD,
          LATER_DIGEST_TURN,
          14,
          "Constellations v1 · 1 update for the lead",
          "working",
          1
        ),
        [
          I.AssistantMessage.make({
            id: "m14",
            text: "B2 proposed a lease task. Leaving it for you; B3 keeps waiting on the bench lock.",
          }),
        ]
      ),
    ],
  };
};

export const STEERED_TURN = "t-lead-steered";

/** The Lead mid-Turn when a digest is steered in: its card sits where the Lead took it. */
export const leadModelSteered = (): SessionModel => {
  const base = leadModel("t-lead-digest", "completed");

  return {
    ...base,
    turns: [
      ...base.turns,
      view(turn(LEAD, STEERED_TURN, 14, "Review B1 against its head.", "completed", 2), [
        I.AssistantMessage.make({
          id: "m14a",
          text: "Reviewing B1 at 3f9c2e1: seven properties hold, trace validation is the gap.",
        }),
        I.UserMessage.make({
          id: "steer:digest",
          text: `${STEERED_DIGEST_OPENING} Fold it into your current work; it is not a new request.`,
        }),
        I.AssistantMessage.make({
          id: "m14b",
          text: "Noted the new Claim. Finishing B1's review first, then I'll look at it.",
        }),
      ]),
    ],
  };
};

export const B1_BRIEF_TURN = "t-b1-brief";

/** B2 mid-Turn: what it said, the calls since, and a test run still printing. */
export const b2Model = (): SessionModel => {
  const running = command("b2-test", "bun test apps/daemon/src/mcp", null);

  const working = view(turn(worker("B2"), "t-b2", 0, "Polaris brief for B2", "working", 31), [
    I.AssistantMessage.make({
      id: "mb2",
      text: "The catalog's schemas are in place. `plan` and `dispatch` share one validator now, so I'm moving their tests onto it before I touch `claim`.",
    }),
    command("b2-lint", "bun run lint", 0),
    command("b2-types", "bun run typecheck", 0),
  ]);

  return {
    // SAFETY: preview sequences only need to be numbers.
    sequence: 41 as SessionModel["sequence"],
    synchronized: true,
    session: workerSessions.find((s) => s.id === worker("B2")) ?? leadSession,
    pendingApprovals: [],
    turns: [
      {
        ...working,
        live: new Map([
          [
            running.id,
            { item: running, text: "", output: "✓ catalog.test.ts (18)\n✓ plan.test.ts (31)\n" },
          ],
        ]),
      },
    ],
  };
};

export const b1Model = (): SessionModel => ({
  // SAFETY: preview sequences only need to be numbers.
  sequence: 40 as SessionModel["sequence"],
  synchronized: true,
  session: workerSessions.find((s) => s.id === worker("B1")) ?? leadSession,
  pendingApprovals: [],
  turns: [
    view(turn(worker("B1"), B1_BRIEF_TURN, 0, "Polaris brief for B1", "completed", 40), [
      I.Reasoning.make({ id: "rb1", text: "", startedAt: ago(40), endedAt: ago(39) }),
      I.AssistantMessage.make({
        id: "mb1",
        text: "Seven of the eight properties hold and the simulator is clean. Trace validation fails on the handover log because nothing records handover yet; that's B5's Task. Claiming with that noted.",
      }),
      command("i-spec", "bun run spec", 0),
      command("i-tests", "bun test …/verification", 0),
      command("i-trace", "trace validation · handover.ndjson", 1),
    ]),
  ],
});

/** The leaderless scene's Lead: archived, its last Turn over. */
export const leadModelArchived = (): SessionModel => ({
  ...leadModel("t-lead-digest", "completed"),
  session: archivedLead,
});
