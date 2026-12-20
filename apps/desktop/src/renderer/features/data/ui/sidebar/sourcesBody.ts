/** What the sidebar's Sources list shows, from the one Data Sources view (03-5), one case each. */
import type { DataSource } from "@polaris/protocol";
import { type AwayState, ResourceView } from "@polaris/view-state";
import { Data, Option } from "effect";
import type { SourcesView } from "../../data/hooks.tsx";

export type SourcesBody = Data.TaggedEnum<{
  /** No list read yet. */
  Looking: Record<never, never>;
  /** The Host is away and no list was read. */
  Away: { readonly connection: AwayState };
  /** The list couldn't be read, and none was before. */
  Failed: { readonly message: string };
  /** A list was read, with no source in it. */
  None: Record<never, never>;
  /** The last list read; `problem` says why it couldn't be read again. */
  Listed: { readonly sources: ReadonlyArray<DataSource>; readonly problem: string | null };
}>;

export const SourcesBody = Data.taggedEnum<SourcesBody>();

const listedOr = (
  last: Option.Option<ReadonlyArray<DataSource>>,
  problem: string | null,
  none: () => SourcesBody
): SourcesBody =>
  Option.match(last, {
    onNone: none,
    onSome: (sources) =>
      sources.length === 0 ? SourcesBody.None() : SourcesBody.Listed({ sources, problem }),
  });

export const sourcesBodyOf = (view: SourcesView): SourcesBody =>
  ResourceView.$match(view, {
    Loading: () => SourcesBody.Looking(),
    Ready: ({ value }) => listedOr(Option.some(value), null, () => SourcesBody.None()),
    Empty: () => SourcesBody.None(),
    Failed: ({ error, last }) =>
      listedOr(last, error.message, () => SourcesBody.Failed({ message: error.message })),
    Away: ({ connection, last }) => listedOr(last, null, () => SourcesBody.Away({ connection })),
  });
