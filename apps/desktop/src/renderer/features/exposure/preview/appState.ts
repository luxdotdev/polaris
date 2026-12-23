/**
 * The app state the previews and tests start from: Vega Studio with every capability, the ledger
 * Workspace and one Agent Session on its main checkout. `offline` takes the Host away.
 */
import { AgentSession, Sequence, SessionId, SessionSummary, Workspace } from "@polaris/protocol";
import { modelFromSnapshot } from "../../../store/hostModel.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { HOST, host } from "../../traces/preview/appState.ts";
import { LEDGER } from "./fixtures.ts";

export { HOST };

export const SESSION = SessionId.make("s-sweep-api-auth");

const ROOT = "/Users/dev/code/ledger";

export const exposureAppState = (
  options: { readonly offline?: boolean; readonly withSession?: boolean } = {}
): AppState => {
  const now = new Date().toISOString();

  const session = new SessionSummary({
    session: new AgentSession({
      id: SESSION,
      workspaceId: LEDGER,
      harness: "claude",
      title: "Sweep api auth",
      cwd: ROOT,
      worktreeId: null,
      state: "idle",
      permissionMode: "supervised",
      model: "opus-5.5",
      effort: null,
      parentSessionId: null,
      forkedFromTurnId: null,
      harnessCursor: null,
      turnCount: 4,
      contextUsage: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    }),
    pendingApprovals: [],
    lastTurnPreview: null,
    subagents: [],
  });

  const shown =
    options.offline === true
      ? { ...host, status: { ...host.status, state: "offline" as const } }
      : host;

  return {
    ...initialState,
    hosts: [shown],
    hostsListed: true,
    hostModels: {
      [HOST]: modelFromSnapshot({
        sequence: Sequence.make(1),
        workspaces: [
          new Workspace({
            id: LEDGER,
            path: ROOT,
            name: "ledger",
            isGitRepo: true,
            worktreeRoot: `${ROOT}.worktrees`,
            hidden: false,
            registeredAt: now,
          }),
        ],
        worktrees: [],
        sessions: options.withSession === false ? [] : [session],
      }),
    },
  };
};
