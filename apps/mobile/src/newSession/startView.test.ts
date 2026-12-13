import { describe, expect, test } from "bun:test";
import { Match } from "effect";
import { forEveryCombination } from "@polaris/view-state/testing";
import type { HarnessOption, NotReadyHarness } from "./harness.ts";
import { chosenOf, type StartInput, StartView, startViewOf } from "./startView.ts";
import type { HarnessLoad } from "./useHarnessChoice.ts";

const OLD_HOST: ReadonlyArray<NotReadyHarness> = [
  { kind: "codex", reason: "Codex · not installed", remedy: "Install it", docsUrl: null },
];

const CLAUDE: HarnessOption = {
  kind: "claude",
  name: "Claude Code",
  status: "ready",
  startable: true,
  permissionModes: ["plan", "auto-edits"],
};

const loadOf = (kind: HarnessLoad["kind"]): HarnessLoad =>
  Match.value(kind).pipe(
    Match.when("loading", (): HarnessLoad => ({ kind: "loading" })),
    Match.when("failed", (): HarnessLoad => ({
      kind: "failed",
      message: "the Host didn't answer",
    })),
    Match.when("loaded", (): HarnessLoad => ({
      kind: "loaded",
      options: [CLAUDE],
      notReady: OLD_HOST,
    })),
    Match.exhaustive
  );

const HOST_IDS = { this: "h-new", previous: "h-old", none: null } as const;

const inputOf = (c: {
  host: "none" | "connected" | "away";
  load: HarnessLoad["kind"];
  loadedFor: "this" | "previous" | "none";
  harness: boolean;
  busy: boolean;
}): StartInput => ({
  host:
    c.host === "none"
      ? null
      : { hostId: "h-new", hostName: "studio", connected: c.host === "connected" },
  load: loadOf(c.load),
  loadedFor: HOST_IDS[c.loadedFor],
  harness: c.harness ? "claude" : null,
  busy: c.busy,
});

const DOMAINS = {
  host: ["none", "connected", "away"],
  load: ["loading", "loaded", "failed"],
  loadedFor: ["this", "previous", "none"],
  harness: [false, true],
  busy: [false, true],
} as const;

type Case = Parameters<typeof inputOf>[0];

/** When each view must show: every one is reached, and only from its own inputs. */
const REACHED: Record<StartView["_tag"], (c: Case) => boolean> = {
  NoWorkspace: (c) => c.host === "none",
  Starting: (c) => c.host !== "none" && c.busy,
  HostAway: (c) => c.host === "away" && !c.busy,
  Checking: (c) =>
    c.host === "connected" && !c.busy && (c.loadedFor !== "this" || c.load === "loading"),
  CheckFailed: (c) =>
    c.host === "connected" && !c.busy && c.loadedFor === "this" && c.load === "failed",
  NotReady: (c) =>
    c.host === "connected" &&
    !c.busy &&
    c.loadedFor === "this" &&
    c.load === "loaded" &&
    !c.harness,
  Ready: (c) =>
    c.host === "connected" && !c.busy && c.loadedFor === "this" && c.load === "loaded" && c.harness,
};

describe("startViewOf", () => {
  test.each(Object.entries(REACHED))(
    "%s shows exactly when its Host, check and start say so",
    (tag, reached) => {
      forEveryCombination(DOMAINS, (c) => {
        expect(startViewOf(inputOf(c))._tag === tag).toBe(reached(c));
      });
    }
  );

  test("a failed Harness check says so, with its message", () => {
    expect(
      startViewOf(
        inputOf({
          host: "connected",
          load: "failed",
          loadedFor: "this",
          harness: true,
          busy: false,
        })
      )
    ).toEqual(StartView.CheckFailed({ hostName: "studio", message: "the Host didn't answer" }));
  });
});

describe("chosenOf", () => {
  test("the chosen Harness, and so its permission note, comes only from this Host's answer", () => {
    forEveryCombination(DOMAINS, (c) => {
      const mine = c.host !== "none" && c.loadedFor === "this" && c.load === "loaded" && c.harness;

      expect(chosenOf(inputOf(c))).toEqual(mine ? CLAUDE : null);
    });
  });
});
