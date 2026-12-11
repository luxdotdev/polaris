/** A Constellation's Lead dismissals for its completion (ADR 0146), from every stored record. */
import { type Constellation, type ConstellationId, leadDismissalsOf } from "@polaris/protocol";
import type { ReadModel } from "../../store/model.ts";
import { resolveVulnerability } from "../../store/vulnerabilities.ts";
import type { ListedDismissal } from "./format.ts";

/** Every record of its Workspace that `id`'s Lead dismissed, in or outside a count Loop. */
export const leadDismissalsIn = (id: ConstellationId) => (model: ReadModel) => {
  const graph = model.constellations.get(id)?.graph;
  const book = graph === undefined ? undefined : model.vulnerabilities?.get(graph.workspaceId);

  if (book === undefined) return [];

  return leadDismissalsOf([...book.vulnerabilities.values()], id).map((entry): ListedDismissal => ({
    ...entry,
    now: resolveVulnerability(book, entry.id)?.status,
  }));
};

/** The Lead's dismissals once `graph` completed, for the reports that say so; none before. */
export const completedDismissals = (model: ReadModel, graph: Constellation) =>
  graph.state === "completed" || graph.state === "archived"
    ? leadDismissalsIn(graph.id)(model)
    : undefined;
