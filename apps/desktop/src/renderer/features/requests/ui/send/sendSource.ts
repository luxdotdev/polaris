/**
 * The Data Source a send's table ran against, from the one Data Sources view (03-5): found, or
 * why not, so a list that failed or a Host away never reads as "no source matches".
 */
import type { DataSource } from "@polaris/protocol";
import { ResourceView } from "@polaris/view-state";
import { Data } from "effect";
import { sourcesIn, type SourcesView } from "../../../data/data/hooks.tsx";
import { hostAwayLine } from "../../../data/ui/hostAway.ts";

export type SendSource = Data.TaggedEnum<{
  Found: { readonly source: DataSource };
  /** No source to act on, and the line that says why. */
  Missing: { readonly line: string };
}>;

export const SendSource = Data.taggedEnum<SendSource>();

export const READING = "Reading data sources";

export const NO_MATCH = "No data source in this checkout matches this database";

/** Why there's no list to look in; null once one was read. */
const unreadLine = (view: SourcesView) =>
  ResourceView.$match(view, {
    Loading: () => READING,
    Failed: ({ error }) => `Couldn't load data sources: ${error.message}`,
    Away: ({ connection }) => hostAwayLine(connection),
    Ready: () => null,
    Empty: () => null,
  });

/** `match` finds the span's source in a list; the last list read stays through a failure. */
export const sendSourceOf = (
  view: SourcesView,
  match: (sources: ReadonlyArray<DataSource>) => DataSource | null
): SendSource => {
  const list = sourcesIn(view);

  if (list === null) return SendSource.Missing({ line: unreadLine(view) ?? READING });
  const source = match(list);

  return source === null ? SendSource.Missing({ line: NO_MATCH }) : SendSource.Found({ source });
};
