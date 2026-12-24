/** A Workspace with a session, a Lead's worker and Worktrees, and that session's Turns. */
import { SessionId, TurnId, TurnItem, WorkspaceId, Worktree, WorktreeId } from "@polaris/protocol";
import { hostModel, hostView } from "../../../../routes/fixtures.testing.ts";
import { turnWith } from "../../../../store/fixtures.testing.ts";
import type { HostModel } from "../../../../store/hostModel.ts";
import {
  emptySessionModel,
  type SessionModel,
  type TurnView,
} from "../../../../store/sessionModel.ts";
import { missionItems } from "../items.ts";

const base = hostModel([
  {
    id: "atlas",
    sessions: [
      { id: "s1", state: "idle", title: "Retry webhooks" },
      { id: "s2", state: "needs-you", title: "Trim the bundle" },
      { id: "w1", state: "working", title: "Ledger backfill", worker: true },
    ],
  },
  { id: "billing", sessions: [{ id: "s3", state: "idle", title: "Invoice export" }] },
]);

const worktree = (id: string, branch: string | null, createdBy: string | null, isMain = false) =>
  new Worktree({
    id: WorktreeId.make(id),
    workspaceId: WorkspaceId.make("atlas"),
    path: `/code/atlas.worktrees/${id}`,
    branch,
    head: "0123456789abcdef",
    createdBySessionId: createdBy === null ? null : SessionId.make(createdBy),
    isMain,
  });

const worktrees = [
  worktree("main", "main", null, true),
  worktree("retry", "retry-webhooks", "s1"),
  worktree("ledger", "ledger-task", "w1"),
  worktree("spare", null, null),
];

export const model: HostModel = {
  ...base,
  worktrees: new Map(worktrees.map((w) => [w.id, w])),
};

export const items = missionItems({
  hosts: [hostView("local")],
  models: { local: model },
  constellations: {},
  visibleViews: ["orchestrate", "review"],
  hostKey: "local",
});

export const edit = (id: string, path: string, status: "completed" | "failed" = "completed") =>
  TurnItem.cases.FileChange.make({ id, changes: [{ path, kind: "modify" }], status });

export const turn = (
  index: number,
  prompt: string,
  changes: ReadonlyArray<TurnItem> = []
): TurnView => ({
  turn: turnWith({ id: TurnId.make(`t${index}`), index, prompt }),
  items: changes,
  live: new Map(),
  subagents: [],
});

export const sessionModel = (turns: ReadonlyArray<TurnView>): SessionModel => ({
  ...emptySessionModel,
  synchronized: true,
  session: model.sessions.get("s1")?.session ?? null,
  turns,
});
