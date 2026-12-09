import type {
  AttemptId,
  Constellation,
  ConstellationId,
  HostId,
  RemoteWorkerAssignment,
  SessionId,
} from "@polaris/protocol";
import { currentGraphAssignment } from "../../store/startupSessions.ts";

interface Bucket {
  readonly assignments: Map<AttemptId, RemoteWorkerAssignment>;
  readonly graphs: Set<ConstellationId>;
}

/** A newer Snapshot can retire another assignment before its own mirror/controller is updated. */
export class MirrorIndex {
  readonly sessions = new Map<SessionId, Bucket>();
  private readonly latest = new Map<ConstellationId, Constellation>();

  add(assignment: RemoteWorkerAssignment) {
    const { graph, attemptId } = assignment;
    const attempt = graph.attempts.find((a) => a.id === attemptId);

    if (!attempt) return;

    const bucket = this.sessions.get(attempt.sessionId) ?? {
      assignments: new Map<AttemptId, RemoteWorkerAssignment>(),
      graphs: new Set<ConstellationId>(),
    };

    bucket.assignments.set(attemptId, assignment);
    bucket.graphs.add(graph.id);
    this.sessions.set(attempt.sessionId, bucket);

    if ((this.latest.get(graph.id)?.revision ?? -1) <= graph.revision)
      this.latest.set(graph.id, graph);
  }

  current(sessionId: SessionId, workerHost: HostId, claims: ReadonlyMap<AttemptId, number>) {
    const bucket = this.sessions.get(sessionId);

    if (!bucket) return null;

    for (const id of bucket.graphs) {
      const graph = this.latest.get(id);

      if (!graph || graph.hostId === workerHost) continue;
      const attempt = currentGraphAssignment(graph, sessionId, workerHost);

      if (
        attempt &&
        !claims.has(attempt.id) &&
        bucket.assignments.get(attempt.id)?.graph.hostId === graph.hostId
      )
        return { graph, attempt };
    }

    return null;
  }
}
