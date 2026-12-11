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
