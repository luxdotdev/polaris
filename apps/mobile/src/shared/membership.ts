/**
 * The Constellation a shared thread belongs to, which decides the Constellation Shares that cover
 * it. A worker's session says; a Lead's or Navigator's is found in the graphs shared with the
 * person, the only ones a Teammate can read.
 */
import type { DaemonClient } from "@polaris/client/rpc";
import {
  type Constellation,
  type ConstellationId,
  type SessionId,
  type SessionWorker,
  type Share,
  ShareTarget,
} from "@polaris/protocol";
import { Effect } from "effect";

/** The Constellations `shares` target, each once. */
export const sharedConstellations = (
  shares: ReadonlyArray<Pick<Share, "target">>
): ReadonlyArray<ConstellationId> => [
  ...new Set(
    shares.flatMap(({ target }) =>
      ShareTarget.guards.Constellation(target) ? [target.constellationId] : []
    )
  ),
];

type Graph = Pick<Constellation, "id" | "createdAt" | "leadSessionId" | "navigatorSessionId">;

/** The oldest that `sessionId` leads or navigates: the Host counts a session in one, its first. */
const heldBy = (graphs: ReadonlyArray<Graph>, sessionId: SessionId): ConstellationId | null =>
  graphs
    .filter((g) => g.leadSessionId === sessionId || g.navigatorSessionId === sessionId)
    .reduce<Graph | null>(
      (first, g) => (first === null || g.createdAt < first.createdAt ? g : first),
      null
    )?.id ?? null;

/** Reads each graph once; one the Host refuses or no longer has covers nothing. */
export const readMembership = (
  client: Pick<DaemonClient, "constellation.status">,
  shared: ReadonlyArray<ConstellationId>,
  sessionId: SessionId,
  worker: SessionWorker | null
): Effect.Effect<ConstellationId | null> =>
  worker !== null
    ? Effect.succeed(worker.constellationId)
    : Effect.forEach(
        shared,
        (constellationId) =>
          client["constellation.status"]({ constellationId, json: true }).pipe(
            Effect.map((result) => result.constellation ?? null),
            Effect.orElseSucceed(() => null)
          ),
        { concurrency: "unbounded" }
      ).pipe(
        Effect.map((graphs) =>
          heldBy(
            graphs.filter((g) => g !== null),
            sessionId
          )
        )
      );
