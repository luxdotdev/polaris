/**
 * Query ranking: fuzzy match inside each kind, Needs You first (ADR 0141). Owned by S
 * (ENG-1357); stubs.
 */
import type { MissionItem } from "./types.ts";

/** Results for a non-empty query; a dead end returns the two dead-end items. */
export const rankQuery = (
  _items: ReadonlyArray<MissionItem>,
  _query: string
): ReadonlyArray<MissionItem> => [];
