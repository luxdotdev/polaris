import { describe, expect, test } from "bun:test";
import { Match } from "effect";
import { forEveryCombination } from "@polaris/view-state/testing";
import type { NotReadyHarness } from "./harness.ts";
import { type StartInput, StartView, startViewOf } from "./startView.ts";
import type { HarnessLoad } from "./useHarnessChoice.ts";

const OLD_HOST: ReadonlyArray<NotReadyHarness> = [
  { kind: "codex", reason: "Codex · not installed", remedy: "Install it", docsUrl: null },
];

const loadOf = (kind: HarnessLoad["kind"]): HarnessLoad =>
  Match.value(kind).pipe(
    Match.when("loading", (): HarnessLoad => ({ kind: "loading" })),
    Match.when("failed", (): HarnessLoad => ({
      kind: "failed",
      message: "the Host didn't answer",
    })),
    Match.when("loaded", (): HarnessLoad => ({ kind: "loaded", options: [], notReady: OLD_HOST })),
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

describe("startViewOf", () => {
  test("a failed Harness check says so, with its message, whatever Harness was chosen before", () => {
    forEveryCombination(DOMAINS, (c) => {
      const view = startViewOf(inputOf(c));
      const failedHere = c.load === "failed" && c.loadedFor === "this";

      if (c.host === "connected" && failedHere && !c.busy)
        expect(view).toEqual(
          StartView.CheckFailed({ hostName: "studio", message: "the Host didn't answer" })
        );
    });
  });

  test("a Host that isn't connected reads as away, never as checking or another Host's answer", () => {
    forEveryCombination(DOMAINS, (c) => {
      const tag = startViewOf(inputOf(c))._tag;

      if (c.host === "away" && !c.busy) expect(tag).toBe("HostAway");
    });
  });

  test("only this Host's answer decides the setup panel and Ready", () => {
    forEveryCombination(DOMAINS, (c) => {
      const tag = startViewOf(inputOf(c))._tag;

      if (tag === "NotReady" || tag === "Ready" || tag === "CheckFailed") {
        expect(c.host).toBe("connected");
        expect(c.loadedFor).toBe("this");
      }

      if (tag === "Ready") expect([c.load, c.harness, c.busy]).toEqual(["loaded", true, false]);
    });
  });

  test("a start in flight is Starting, so nothing that changes it stays live", () => {
    forEveryCombination(DOMAINS, (c) => {
      const tag = startViewOf(inputOf(c))._tag;

      if (c.host !== "none") expect(tag === "Starting").toBe(c.busy);
    });
  });
});
