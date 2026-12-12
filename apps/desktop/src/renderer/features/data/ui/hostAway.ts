import { type AwayState, ResourceView } from "@polaris/view-state";
import type { SourcesView } from "../data/hooks.tsx";
import { Match } from "effect";

/** Why no Data Sources list is read while the Host is away, by its Connection State. */
export const hostAwayLine = (connection: AwayState) =>
  Match.value(connection).pipe(
    Match.when("offline", () => "Host offline"),
    Match.when("reconnecting", () => "Reconnecting to the host…"),
    Match.when("needs-attention", () => "Host needs attention"),
    Match.exhaustive
  );

/** Why a query opened with no source when no list could be looked in; none when one was read. */
export const unreadNotice = (view: SourcesView) =>
  ResourceView.$match(view, {
    Failed: ({ error }) =>
      `Couldn't load data sources: ${error.message}. Choose a data source to run it.`,
    Away: ({ connection }) =>
      `${hostAwayLine(connection)}. Choose a data source to run it once it's back.`,
    Loading: () => "The data sources aren't read yet. Choose a data source to run it.",
    Ready: () => undefined,
    Empty: () => undefined,
  });
