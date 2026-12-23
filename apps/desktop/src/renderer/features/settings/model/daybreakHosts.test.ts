import { describe, expect, test } from "bun:test";
import {
  leftOutLine,
  reviewerLeftOut,
  sharedReviewer,
  withoutDaybreakPicks,
} from "./daybreakHosts.ts";
import {
  type Choice,
  DEFAULT_POLICY,
  type HostReviewer,
  type Settings,
  SOL,
  withWalkthrough,
} from "./reviewer.ts";

const DAYBREAK: Choice = { harness: "codex", model: "gpt-6-sol", effort: "high", daybreak: true };

const OPUS: Choice = { harness: "claude", model: "opus", effort: null };

const settings = (choice: Choice | null, written: Choice | null = null): Settings =>
  withWalkthrough({ default: choice, workspaces: {}, ...DEFAULT_POLICY }, { choice: written });

const loaded = (value: Settings): HostReviewer => ({
  kind: "loaded",
  settings: value,
  resolved: { choice: value.default, source: "settings", note: null },
});

const ATTIC = { key: "attic", label: "attic-rpi" };

describe("a Host that can't save Daybreak", () => {
  test("keeps its own reviewer, walkthrough and override where the change has Daybreak", () => {
    const current = { ...settings(SOL, OPUS), workspaces: { api: OPUS } };

    const next = {
      ...settings(DAYBREAK, DAYBREAK),
      workspaces: { api: DAYBREAK, web: DAYBREAK, docs: SOL },
      onPullRequests: false,
    };

    expect(withoutDaybreakPicks(next, current)).toEqual({
      ...current,
      workspaces: { api: OPUS, docs: SOL },
      onPullRequests: false,
    });
  });

  test("still gets a walkthrough switched off while its pick has Daybreak", () => {
    const next = withWalkthrough(settings(SOL, DAYBREAK), { enabled: false });

    expect(withoutDaybreakPicks(next, settings(SOL, OPUS)).walkthrough).toEqual({
      enabled: false,
      ...OPUS,
    });
  });

  test("is named with what it keeps, and isn't counted as a difference", () => {
    const line = (shared: Settings, own: Settings) =>
      reviewerLeftOut({ studio: loaded(shared), attic: loaded(own) }, [ATTIC]);

    const start = "The daemon on attic-rpi can't";

    expect(line(settings(DAYBREAK), settings(SOL))).toBe(
      `${start} review with Daybreak yet, so it keeps the reviewer it has.`
    );
    expect(line(settings(SOL, DAYBREAK), settings(SOL))).toBe(
      `${start} write walkthroughs with Daybreak yet, so it keeps the model it has.`
    );
    expect(line(settings(DAYBREAK, DAYBREAK), settings(SOL))).toBe(
      `${start} review with Daybreak yet, so it keeps the reviewer and walkthrough it has.`
    );
    expect(line(settings(SOL), settings(OPUS))).toBeNull();
    expect(
      line(withWalkthrough(settings(SOL, DAYBREAK), { enabled: false }), settings(SOL))
    ).toBeNull();

    const reviewers = { studio: loaded(settings(DAYBREAK)), attic: loaded(settings(SOL)) };

    expect(sharedReviewer(reviewers, [ATTIC])).toEqual({ choice: DAYBREAK, differs: false });
    expect(sharedReviewer(reviewers, [])).toEqual({ choice: DAYBREAK, differs: true });
  });

  test("several are listed together", () => {
    expect(leftOutLine("reviewer", ["attic-rpi", "Linux VM"])).toBe(
      "The daemons on attic-rpi and Linux VM can't review with Daybreak yet, so they keep the reviewers they have."
    );
  });
});
