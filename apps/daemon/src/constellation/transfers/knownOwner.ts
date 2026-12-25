import type { Constellation } from "@polaris/protocol";
import { Effect } from "effect";
import type { EventStore } from "../../store/EventStore.ts";
import { transferError } from "../worktrees.ts";
import type { TransferStorage } from "./storage.ts";

/**
 * V-8: this Host's own graph, or the first assignment, fixes a Constellation's owner Host; `graph`
 * is refused when it names another.
 */
export const requireKnownOwner = Effect.fnUntraced(function* (
  graph: Constellation,
  store: EventStore["Service"],
  storage: Pick<TransferStorage["Service"], "assignments">
) {
  const own = (yield* store.model).constellations.get(graph.id)?.graph;
  const mirrored = (yield* storage.assignments).map((a) => a.graph);

  if (
    (own === undefined ? mirrored : [own, ...mirrored]).some(
      (k) => k.id === graph.id && k.hostId !== graph.hostId
    )
  )
    return yield* transferError("E-ASSIGNMENT", "A Constellation's owner Host cannot change");
});
