/**
 * Auto-archive for Constellations (ENG-1259): a completed Constellation this Host owns archives
 * once it has gone the Host's `afterDays` without a graph event, as a Dormant session does. It
 * follows the session sweep's settings and timer (`engine/autoArchive.ts`) and archives through
 * the same `SetState Archive` command a Lead or the user sends.
 */
import {
  type AutoArchiveSettings,
  CommandId,
  type Constellation,
  ConstellationCommand,
  type HostId,
  SetConstellationStateAction,
} from "@polaris/protocol";
import { Effect } from "effect";
import type { ArchiveFollower } from "../engine/autoArchive.ts";
import type { Constellations } from "./service.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

type Graph = Pick<Constellation, "id" | "hostId" | "state" | "updatedAt">;

/**
 * The completed Constellations to archive now, oldest first. Last activity is the graph's
 * `updatedAt`: the time of the latest event folded into it.
 */
export const constellationsDueForArchive = <G extends Graph>(
  graphs: Iterable<G>,
  owner: HostId,
  settings: AutoArchiveSettings,
  now: number
): ReadonlyArray<G> => {
  if (settings.afterDays === null) return [];
  const cutoff = now - settings.afterDays * DAY_MS;

  return [...graphs]
    .filter(
      (graph) =>
        graph.state === "completed" &&
        graph.hostId === owner &&
        Date.parse(graph.updatedAt) <= cutoff
    )
    .toSorted((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
};

/** The follower the Constellation composition hands to the Engine's auto-archive sweep. */
export const archiveCompletedConstellations =
  (
    commands: Pick<Constellations["Service"], "command">,
    graphs: Effect.Effect<Iterable<Graph>>,
    owner: HostId
  ): ArchiveFollower =>
  (settings, now) =>
    Effect.gen(function* () {
      const due = constellationsDueForArchive(yield* graphs, owner, settings, now);

      // Keyed by the last activity: a repeat replays the receipt, a later event starts over.
      yield* Effect.forEach(
        due,
        (graph) =>
          commands
            .command(
              { kind: "user" },
              CommandId.make(`auto-archive:${graph.id}:${graph.updatedAt}`),
              ConstellationCommand.cases.SetState.make({
                constellationId: graph.id,
                action: SetConstellationStateAction.cases.Archive.make({}),
              })
            )
            .pipe(
              // A refusal is the graph's state, not a fault: the next sweep reads it again.
              Effect.catchTag("ConstellationRejected", (error) =>
                Effect.logDebug(`auto-archive skipped Constellation ${graph.id}`, error)
              ),
              Effect.catchCause((cause) =>
                Effect.logWarning("Constellation auto-archive failed", cause)
              )
            ),
        { discard: true }
      );

      if (due.length > 0)
        yield* Effect.logInfo(`auto-archived ${due.length} completed Constellations`);
    });
