/** A Constellation OWNER runs with one Attempt on WORKER, and the Hosts around it. */
import {
  Attempt,
  AttemptCause,
  AttemptId,
  Constellation,
  ConstellationId,
  ConstellationSettings,
  HostId,
  HostInfo,
  SessionId,
  TaskId,
  WorkspaceId,
} from "@polaris/protocol";

export const OWNER = HostId.make("owner");

export const WORKER = HostId.make("worker");

export const OTHER = HostId.make("other");

const time = "2026-10-01T00:00:00.000Z";

export const graph = (id: string) =>
  new Constellation({
    id: ConstellationId.make("graph"),
    workspaceId: WorkspaceId.make("ws"),
    hostId: OWNER,
    leadSessionId: SessionId.make("lead"),
    name: "Build",
    state: "running",
    revision: 0,
    settings: ConstellationSettings.make({}),
    tasks: [],
    pendingNotifications: [],
    createdAt: time,
    updatedAt: time,
    attempts: [
      Attempt.make({
        id: AttemptId.make(id),
        taskId: TaskId.make("A"),
        revision: 0,
        cause: AttemptCause.cases.Initial.make({}),
        by: SessionId.make("lead"),
        sessionId: SessionId.make(id),
        hostId: WORKER,
        worktree: "/tmp",
        branch: "worker",
        base: "base",
        state: "working",
        claimedAt: null,
        approvedByUserAt: null,
        handedUpAt: null,
        handedUpReason: null,
        nudgedAt: null,
        startedAt: time,
      }),
    ],
  });

export const hostInfo = (hostId: HostId) =>
  new HostInfo({
    hostId,
    hostname: hostId,
    platform: "darwin-arm64",
    daemonVersion: "0",
    homeDir: "/tmp",
    startedAt: time,
  });
