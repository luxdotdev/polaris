import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { Option } from "effect";
import type { IpcError } from "../../../../shared/api.ts";
import { statsFixture } from "../preview/stats.ts";
import { shownStats, StatsView, statsViewOf } from "./statsView.ts";

const STATS = statsFixture(7);

const ERROR: IpcError = { code: "Unknown", message: "Host busy" };

test("stats once read stay on show through a refresh and a failure; Waiting only before any (02-9)", () => {
  forEveryCombination({ value: ["none", "read"], end: ["open", "answered", "failed"] }, (input) => {
    const view = statsViewOf({
      value: input.value === "read" ? Option.some(STATS) : Option.none(),
      end: Option.fromNullishOr(
        input.end === "open" ? null : Option.fromNullishOr(input.end === "failed" ? ERROR : null)
      ),
    });

    expect(shownStats(view)).toBe(input.value === "read" ? STATS : null);
    expect(StatsView.$is("Failed")(view)).toBe(input.end === "failed");
    expect(StatsView.$is("Ready")(view) && view.refreshing).toBe(
      input.value === "read" && input.end === "open"
    );
  });
});

test.each<[string, Parameters<typeof statsViewOf>[0], StatsView]>([
  ["nothing yet", { value: Option.none(), end: Option.none() }, StatsView.Reading()],
  [
    "a failure before any",
    { value: Option.none(), end: Option.some(Option.some(ERROR)) },
    StatsView.Failed({ error: ERROR, last: null }),
  ],
  [
    "a failure after some",
    { value: Option.some(STATS), end: Option.some(Option.some(ERROR)) },
    StatsView.Failed({ error: ERROR, last: STATS }),
  ],
  [
    "a refresh in flight",
    { value: Option.some(STATS), end: Option.none() },
    StatsView.Ready({ view: STATS, refreshing: true }),
  ],
  [
    "an answer",
    { value: Option.some(STATS), end: Option.some(Option.none()) },
    StatsView.Ready({ view: STATS, refreshing: false }),
  ],
])("%s: the view carries the stats and the failure as they were (02-9)", (_, feed, expected) => {
  expect(statsViewOf(feed)).toEqual(expected);
});
