/** Data Sources views for the approval card's tests: the fixture's analytics source at an access. */
import { DataSource } from "@polaris/protocol";
import { ResourceView } from "@polaris/view-state";
import { Option, Schema } from "effect";
import type { SourcesView } from "../data/hooks.tsx";
import { FIXTURE_SOURCES } from "../preview/fixtures.ts";

const withAnalytics = (access: DataSource["access"]): ReadonlyArray<DataSource> =>
  FIXTURE_SOURCES.map((s) =>
    s.id === "src-analytics" ? new DataSource({ ...Schema.encodeSync(DataSource)(s), access }) : s
  );

/** A live list saying the target is at `access`. */
export const listedAt = (access: DataSource["access"]): SourcesView =>
  ResourceView.Ready({ value: withAnalytics(access) });

export const NOT_APPROVED = listedAt("needs-approval");

export const APPROVED = listedAt("approved");

/** The feed failed; the list it kept still says approved. */
export const FAILED_APPROVED: SourcesView = ResourceView.Failed({
  error: { code: "Unavailable", message: "the checkout's data sources can't be read" },
  last: Option.some(withAnalytics("approved")),
});
