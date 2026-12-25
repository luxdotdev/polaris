/** Data Sources views for the approval card's tests: the fixture's analytics source at an access. */
import { DataSource } from "@polaris/protocol";
import { ResourceView } from "@polaris/view-state";
import { Option, Schema } from "effect";
import type { SourcesView } from "../data/hooks.tsx";
import { FIXTURE_ASKED_AFTER, FIXTURE_SOURCES } from "../preview/fixtures.ts";

const withAnalytics = (
  access: DataSource["access"],
  approvedSequence?: number
): ReadonlyArray<DataSource> =>
  FIXTURE_SOURCES.map((s) =>
    s.id === "src-analytics"
      ? new DataSource({
          ...Schema.encodeSync(DataSource)(s),
          access,
          ...(approvedSequence === undefined ? undefined : { approvedSequence }),
        })
      : s
  );

/** A live list saying the target is at `access`, approved by the event at `approvedSequence`. */
export const listedAt = (access: DataSource["access"], approvedSequence?: number): SourcesView =>
  ResourceView.Ready({ value: withAnalytics(access, approvedSequence) });

export const NOT_APPROVED = listedAt("needs-approval");

/** Approved after a fixture request was raised. */
export const APPROVED = listedAt("approved", FIXTURE_ASKED_AFTER + 1);

/** Approved before a fixture request: a list from before the revoke that led to it. */
export const APPROVED_BEFORE = listedAt("approved", FIXTURE_ASKED_AFTER - 1);

/** An older Daemon's approval, with no sequence. */
export const APPROVED_UNNUMBERED = listedAt("approved");

/** The feed failed; the list it kept still says approved. */
export const FAILED_APPROVED: SourcesView = ResourceView.Failed({
  error: { code: "Unavailable", message: "the checkout's data sources can't be read" },
  last: Option.some(withAnalytics("approved", FIXTURE_ASKED_AFTER + 1)),
});
