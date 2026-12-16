/**
 * The app state the previews and tests start from: Orchard connected with every capability,
 * the parcelbox Workspace, each Sweep's agent session and the fixing sessions.
 */
import {
  AgentSession,
  HostInfo,
  Sequence,
  type SessionId,
  type SessionState,
  SessionSummary,
  Workspace,
  Worktree,
  WorktreeId,
} from "@polaris/protocol";
import { modelFromSnapshot } from "../../../store/hostModel.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { HOST, host } from "../../traces/preview/appState.ts";
import {
  EXPORT_FIX_SESSION,
  FIX_SESSION,
  PARCELBOX,
  SWEEP_RUNNERS,
  sweepSession,
} from "./records.ts";

export { HOST };

const ROOT = "/home/dev/code/parcelbox";

const FIX_WORKTREE = WorktreeId.make("wt-upload-disposition");

const SWEEP_TITLES = [
  "Sweep sign-in and sessions",
  "Sweep authorization and uploads",
  "Sweep config and debug routes",
  "Sweep headers and CSP",
  "Sweep uploads, second look",
  "Re-check fixed and open",
  "Sweep billing routes",
];

interface SessionSpec {
  readonly id: SessionId;
  readonly title: string;
  readonly harness: string;
  readonly model: string | null;
  readonly state: SessionState;
  readonly worktree?: boolean;
}

const summary = (now: string, s: SessionSpec) =>
  new SessionSummary({
    session: new AgentSession({
      id: s.id,
      workspaceId: PARCELBOX,
      harness: s.harness,
      title: s.title,
      cwd: s.worktree === true ? `${ROOT}.worktrees/fix-upload-disposition` : ROOT,
      worktreeId: s.worktree === true ? FIX_WORKTREE : null,
      state: s.state,
      permissionMode: "supervised",
      model: s.model,
      effort: null,
      parentSessionId: null,
      forkedFromTurnId: null,
      harnessCursor: null,
      turnCount: 6,
      contextUsage: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    }),
    pendingApprovals: [],
    lastTurnPreview: null,
    subagents: [],
  });

const SESSIONS: ReadonlyArray<SessionSpec> = [
  ...([1, 2, 3, 4, 5, 6, 7] as const).map((n): SessionSpec => ({
    id: sweepSession(n),
    title: SWEEP_TITLES[n - 1] ?? "",
    ...SWEEP_RUNNERS[n],
    state: n === 7 ? "working" : "idle",
  })),
  {
    id: FIX_SESSION,
    title: "Fix: send uploads as attachments",
    harness: "codex",
    model: "gpt-6.1",
    state: "working",
    worktree: true,
  },
  {
    id: EXPORT_FIX_SESSION,
    title: "Fix: check the organization on export",
    harness: "claude",
    model: "opus-5.5",
    state: "idle",
  },
];

/** The fixture Host under a synthetic name, with a synthetic home directory. */
const PREVIEW_HOST = {
  ...host,
  label: "Orchard",
  status: {
    ...host.status,
    host:
      host.status.host === null
        ? null
        : new HostInfo({
            hostId: host.status.host.hostId,
            hostname: "orchard",
            platform: host.status.host.platform,
            daemonVersion: host.status.host.daemonVersion,
            homeDir: "/home/dev",
            startedAt: host.status.host.startedAt,
          }),
  },
};

/** `withSessions: false` is a Workspace no agent has worked in yet. */
export const vulnerabilitiesAppState = (withSessions = true): AppState => {
  const now = new Date().toISOString();

  return {
    ...initialState,
    hosts: [PREVIEW_HOST],
    hostsListed: true,
    hostModels: {
      [HOST]: modelFromSnapshot({
        sequence: Sequence.make(1),
        workspaces: [
          new Workspace({
            id: PARCELBOX,
            path: ROOT,
            name: "parcelbox",
            isGitRepo: true,
            worktreeRoot: `${ROOT}.worktrees`,
            hidden: false,
            registeredAt: now,
          }),
        ],
        worktrees: [
          new Worktree({
            id: FIX_WORKTREE,
            workspaceId: PARCELBOX,
            path: `${ROOT}.worktrees/fix-upload-disposition`,
            branch: "fix/upload-disposition",
            head: "4e1c9a0",
            createdBySessionId: FIX_SESSION,
            isMain: false,
          }),
        ],
        sessions: withSessions ? SESSIONS.map((s) => summary(now, s)) : [],
      }),
    },
  };
};
