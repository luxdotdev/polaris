import type { ProfileDetail } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { Predicate } from "effect";
import type { Loaded } from "../../data/hooks.tsx";
import { buildProfile, LEDGER_PROFILE } from "../../preview/profiles.ts";
import { ProfileBodyView, profileBodyOf, RECORDING_FAILED } from "./bodyView.ts";

const DETAIL = buildProfile(LEDGER_PROFILE, [{ fn: "recalculateOverdue", at: 0, ms: 10 }]);

const READ_ERROR = { code: "E-PROFILE-UNREADABLE", message: "ends partway", fix: "Record again" };

const LOADED: ReadonlyArray<Loaded<ProfileDetail>> = [
  { status: "loading" },
  { status: "ready", value: DETAIL },
  { status: "failed", error: READ_ERROR },
];

const DOMAINS = {
  status: ["recording", "completed", "failed"],
  loaded: LOADED,
  connected: [true, false],
} as const;

test("the chart shows exactly when a completed recording's read answered", () => {
  forEveryCombination(DOMAINS, (input) => {
    const tag = profileBodyOf(input)._tag;

    expect(tag === "Chart").toBe(input.status === "completed" && input.loaded.status === "ready");
  });
});

test("a failed recording always reads as failed, never as reading or a chart", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = profileBodyOf(input);
    const failed = input.status === "failed" || input.loaded.status === "failed";

    expect(Predicate.isTagged(view, "Failed")).toBe(failed && input.status !== "recording");

    if (ProfileBodyView.$is("Failed")(view))
      expect(view.message).toBe(
        input.loaded.status === "failed" ? READ_ERROR.message : RECORDING_FAILED
      );
  });
});

test("a read still in flight is Reading while connected and Away while the Host is not", () => {
  forEveryCombination(DOMAINS, (input) => {
    const tag = profileBodyOf(input)._tag;
    const waiting = input.status === "completed" && input.loaded.status === "loading";

    expect(tag === "Reading").toBe(waiting && input.connected);
    expect(tag === "Away").toBe(waiting && !input.connected);
    expect(tag === "Recording").toBe(input.status === "recording");
  });
});
