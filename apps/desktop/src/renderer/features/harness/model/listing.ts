/**
 * What the model picker's Models list shows (catalog 06-11, ADR 0145): one view from the listing
 * and whether a Turn blocks Model changes, so the lines never render side by side.
 */
import { Data } from "effect";
import type { ListingEntry } from "../listings.ts";
import type { ModelData } from "./models.ts";

export type ModelsView = Data.TaggedEnum<{
  /** A Turn in flight: the reason replaces the list. */
  Blocked: { readonly reason: string };
  /** Nothing listed yet, and the Harness is being asked. */
  Loading: Record<never, never>;
  /** Nothing listed, and the last ask failed. */
  Failed: { readonly error: string };
  /** The last good answer; `refreshing` while it's asked again, `error` when that failed. */
  Listed: {
    readonly models: ReadonlyArray<ModelData>;
    readonly refreshing: boolean;
    readonly error: string | null;
  };
}>;

export const ModelsView = Data.taggedEnum<ModelsView>();

export interface ModelsInput {
  readonly blocked: string | undefined;
  /** Undefined until the first ask starts. */
  readonly entry: ListingEntry | undefined;
}

export const modelsViewOf = ({ blocked, entry }: ModelsInput): ModelsView => {
  if (blocked !== undefined) return ModelsView.Blocked({ reason: blocked });

  if (entry === undefined) return ModelsView.Loading();
  const { last, error, asking } = entry;

  if (last !== null)
    return ModelsView.Listed({
      models: last.models,
      refreshing: asking,
      error: asking ? null : error,
    });

  return asking || error === null ? ModelsView.Loading() : ModelsView.Failed({ error });
};
