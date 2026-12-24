import { afterEach, describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import type { ConnectionState, HostStreamItem } from "@polaris/protocol";
import { applyHostItem, emptyHostFeed } from "../home/feed/fold.ts";
import {
  commandApproval,
  minutesAgo,
  originApproval,
  question,
  session,
  snapshot,
  summary,
  synchronized,
  type SnapshotInput,
  workspace,
} from "../home/fixtures.testing.ts";
import { answers, answerViewOf, isLive, sendAnswer, showsFailure } from "../home/model/answer.ts";
import { buildHome, type HomeHost } from "../home/model/home.ts";
import {
  Below,
  belowOf,
  choicesOf,
  isNight,
  skyLine,
  starLabel,
  starLimit,
  starsOf,
  targetKeyOf,
  targetsOf,
  wantsDetail,
  wantsLine,
} from "./monitor.ts";

const host = (items: ReadonlyArray<HostStreamItem>, connection: ConnectionState = "connected") =>
  ({
    hostId: "studio",
    name: "Vega Studio",
    connection,
    followed: { state: items.reduce(applyHostItem, emptyHostFeed), seen: true, error: null },
  }) satisfies HomeHost;

const home = (sessions: NonNullable<SnapshotInput["sessions"]>) =>
  buildHome(
    [host([snapshot({ workspaces: [workspace("w1", "polaris")], sessions }), synchronized()])],
    null
  );

const night = home([
  summary(session({ id: "spike", title: "Spike GPUI review screen", state: "needs-you" }), [
    commandApproval("spike", "r1", "cargo build --release", minutesAgo(42)),
  ]),
  summary(session({ id: "form", title: "Fix eligibility form", state: "needs-you" }), [
    question("form", "r2", "Monthly or annually?", ["Annual", "Monthly"]),
  ]),
  summary(session({ id: "planning", title: "Polaris planning", state: "working" })),
  summary(session({ id: "relay", title: "Relay codec", state: "working", harness: "codex" })),
  summary(session({ id: "proto", title: "Old prototype", state: "idle" })),
]);

const asksOne = summary(session({ id: "one", title: "One", state: "needs-you" }), [
  commandApproval("one", "r1", "bun test"),
]);

describe("the monitor", () => {
  test("needs you and working sessions stand on the horizon; idle ones stay on Home", () => {
    expect(starsOf(night, 9).map((s) => [s.label, s.tone, s.working])).toEqual([
      ["spike-gpui-review…", "needs-you", false],
      ["fix-eligibility-f…", "needs-you", false],
      ["polaris-planning", "working", true],
      ["relay-codec", "working", true],
    ]);
  });

  test("celestials are spaced evenly across the sky, as many as their slots allow", () => {
    expect(starsOf(night, 9).map((s) => s.x)).toEqual([0.125, 0.375, 0.625, 0.875]);
    expect(starLimit(669)).toBe(5);
    expect(starsOf(night, starLimit(300)).map((s) => s.label)).toEqual([
      "spike-gpui-review…",
      "fix-eligibility-f…",
    ]);
  });

  test.each([
    ["command", "Wants to run"],
    ["file-change", "Wants to change"],
    ["tool", "Wants to use"],
  ] as const)("a %s permission reads %p before its detail", (kind, line) => {
    expect(wantsLine(kind)).toBe(line);
  });

  test("the sky line counts working and needs you, in the singular for one", () => {
    expect(skyLine(night)).toEqual({ working: "2 working", needsYou: "2 need you" });
    expect(skyLine(home([asksOne]))).toEqual({ working: "", needsYou: "1 needs you" });
    expect(skyLine(home([]))).toEqual({ working: "", needsYou: "" });
  });

  test("targets are the answerable needs you items, capped to what fits", () => {
    const ids = (from: typeof night, limit: number) =>
      targetsOf(from, limit).map((row) => String(row.session.id));

    expect(ids(night, 1)).toEqual(["spike"]);

    // Nothing to answer on it: it waits on Home.
    const stopped = home([summary(session({ id: "stopped", state: "needs-you" })), asksOne]);
    expect(stopped.sections.needsYou).toHaveLength(2);
    expect(ids(stopped, 9)).toEqual(["one"]);
  });

  test.each([
    [23, true],
    [3, true],
    [6, false],
    [13, false],
    [21, false],
  ])("at %i:00 the targets dim: %p", (hour, dim) => {
    expect(isNight(hour)).toBe(dim);
  });

  test("the command after Wants to run drops its prompt sign, and nothing else", () => {
    expect(wantsDetail("$ cargo build --release")).toBe("cargo build --release");
    expect(wantsDetail("echo $ HOME")).toBe("echo $ HOME");
  });

  test("a title with nothing to slug reads untitled", () => {
    expect(starLabel("…")).toBe("untitled");
  });
});

describe("below the fold (17-11)", () => {
  test("approval cards show exactly when some are answerable here, On Home when none are, and Nothing needs you when nothing does", () => {
    forEveryCombination(
      { targets: [0, 1, 4], needsYou: [0, 1, 4, 6], working: [0, 2] },
      ({ targets, needsYou, working }) => {
        if (needsYou < targets) return;

        const below = belowOf({
          targets: Array.from({ length: targets }, (_, i) => i),
          needsYou,
          working,
        });

        expect(Below.$is("Cards")(below)).toBe(targets > 0);
        expect(Below.$is("OnHome")(below)).toBe(targets === 0 && needsYou > 0);
        expect(Below.$is("Calm")(below)).toBe(needsYou === 0 && working > 0);
        expect(Below.$is("Blank")(below)).toBe(needsYou === 0 && working === 0);
      }
    );
  });

  test("whenever the sky says some need you, the lower half counts the same and says where they are", () => {
    forEveryCombination(
      { targets: [0, 1, 4], needsYou: [0, 1, 4, 6], working: [0, 2] },
      ({ targets, needsYou, working }) => {
        if (needsYou < targets) return;

        const below = belowOf({
          targets: Array.from({ length: targets }, (_, i) => i),
          needsYou,
          working,
        });

        const counted = Below.$match(below, {
          Blank: () => 0,
          Calm: () => 0,
          OnHome: (b) => b.needsYou,
          Cards: (b) => {
            expect(b.targets.length + b.more).toBe(needsYou);

            return b.needsYou;
          },
        });

        expect(counted).toBe(needsYou);
      }
    );
  });
});

describe("a card's answer (17-11)", () => {
  afterEach(() => answers.clear());

  const row = targetsOf(night, 1)[0]!;
  const first = commandApproval("spike", "r1", "cargo build --release");
  const next = commandApproval("spike", "r9", "cargo test");

  const viewOf = (approval: typeof first, stale = false) =>
    answerViewOf({ action: answers.get(targetKeyOf(row, approval)).value, connected: !stale });

  test("a failed reply stays on its request: the session's next approval opens unanswered", async () => {
    await sendAnswer(targetKeyOf(row, first), () => Promise.reject(new Error("refused")));

    expect(showsFailure(viewOf(first))).toBe(true);
    expect(showsFailure(viewOf(next))).toBe(false);
    expect(isLive(viewOf(next))).toBe(true);
  });
});

test("an origin's approval is allowed once from the hero, never always (ENG-1628)", () => {
  const labels = (approval: Parameters<typeof choicesOf>[0]) =>
    choicesOf(approval).map((choice) => choice.label);

  expect(labels(originApproval("s1", "r1", "POST"))).toEqual(["Allow once"]);
  expect(labels(commandApproval("s1", "r1", "ls"))).toEqual(["Approve", "Always here"]);
  expect(
    labels(Object.assign(commandApproval("s1", "r1", "curl [secret]"), { textExact: false }))
  ).toEqual([]);
});
