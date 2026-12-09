/**
 * The empty query's fixed sections and the stable-rows merge (ADR 0141). Owned by S (ENG-1357);
 * stubs until S fills them.
 */
import type { MissionItem, Section } from "./types.ts";

/** Everything the sections are built from, already turned into rows. */
export interface SectionInput {
  readonly items: ReadonlyArray<MissionItem>;
  /** Place and session ids opened lately on this device, newest first. */
  readonly recent: ReadonlyArray<string>;
  /** Item id → frecency score from `frecency.ts`. */
  readonly frecency: ReadonlyMap<string, number>;
  /** Epoch ms, for Finished's 12-hour window. */
  readonly now: number;
}

/** Needs you · Finished · Recent · Frequent · Working, capped, empty ones left out. */
export const buildSections = (_input: SectionInput): ReadonlyArray<Section> => [];

/**
 * Merges late results into what is shown: the focused row and every row still present keep
 * their place; only rows that left are replaced.
 */
export const stableMerge = (
  shown: ReadonlyArray<MissionItem>,
  _next: ReadonlyArray<MissionItem>,
  _focusedId: string | null
): ReadonlyArray<MissionItem> => shown;
