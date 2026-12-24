import { AgentSession, SessionId, Workspace, WorkspaceId } from "@polaris/protocol";

const AT = "2026-01-01T00:00:00.000Z";

export const SID = SessionId.make("s1");

const WS = WorkspaceId.make("ws1");

export const workspace = new Workspace({
  id: WS,
  path: "/fence",
  name: "fence",
  isGitRepo: true,
  worktreeRoot: "/fence.worktrees",
  hidden: false,
  registeredAt: AT,
});

export const session = (id: SessionId, cwd: string) =>
  new AgentSession({
    id,
    workspaceId: WS,
    harness: "codex",
    title: "one",
    cwd,
    worktreeId: null,
    state: "idle",
    permissionMode: "supervised",
    model: null,
    effort: null,
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 0,
    contextUsage: null,
    lastError: null,
    createdAt: AT,
    updatedAt: AT,
  });
