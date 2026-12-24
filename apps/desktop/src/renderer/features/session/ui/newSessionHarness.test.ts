import type { HarnessStatus, PermissionMode } from "@polaris/protocol";
import { describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { AvailabilityCheck } from "../../harness/model/check.ts";
import { harnessOptions } from "../../harness/model/options.ts";
import { HarnessView, harnessViewOf } from "./newSessionHarness.ts";

const MODES: ReadonlyArray<PermissionMode> = ["supervised", "auto-edits", "auto"];

const probe = (harness: string, status: HarnessStatus) => ({
  harness,
  status,
  version: status === "not-installed" || status === "unsupported" ? null : "2.1.300",
  minVersion: "2.0.0",
  signInKind: null,
  olderThanTested: null,
  detail: null,
  signInArgv: null,
  permissionModes: MODES,
});

const report = (...probes: ReadonlyArray<ReturnType<typeof probe>>) =>
  harnessOptions({ harnesses: probes, checkedAt: "2026-12-04T00:00:00.000Z" }, []);

const DOMAINS = {
  choice: [
    null,
    { kind: "harness", harness: "codex" },
    { kind: "harness", harness: "claude" },
    { kind: "fork" },
  ] as const,
  forkHarness: [null, "claude", "codex", "mystery"],
  check: [
    AvailabilityCheck.Checking(),
    AvailabilityCheck.Reported(),
    AvailabilityCheck.CannotCheck(),
  ],
  options: [
    [],
    report(probe("codex", "ready")),
    report(probe("codex", "ready"), probe("claude", "needs-sign-in")),
    report(probe("claude", "needs-sign-in")),
    report(probe("codex", "unknown")),
    report(probe("codex", "not-installed"), probe("claude", "ready")),
    report(probe("claude", "outdated"), probe("codex", "ready")),
    report(probe("claude", "unsupported"), probe("codex", "ready")),
    report(probe("claude", "unsupported")),
  ],
};

/** The Host's word on whether a session may start: ready, or it couldn't say. */
const MAY_START: Readonly<Record<HarnessStatus, boolean>> = {
  ready: true,
  unknown: true,
  "needs-sign-in": false,
  "not-installed": false,
  unsupported: false,
  outdated: false,
};

describe("harnessViewOf", () => {
  test("exactly a missing choice shows no Harness, saying what the check knows; a fork without a source asks for one", () => {
    forEveryCombination(DOMAINS, (input) => {
      const view = harnessViewOf(input);

      expect(HarnessView.$is("NoHarness")(view)).toBe(input.choice === null);

      if (HarnessView.$is("NoHarness")(view)) expect(view.check).toEqual(input.check);

      if (input.choice?.kind === "fork" && input.forkHarness === null)
        expect(view._tag).toBe("ChooseSource");
    });
  });

  test("a Harness the report lists starts as its status says, and only one that can't says what to set up", () => {
    forEveryCombination(DOMAINS, (input) => {
      const view = harnessViewOf(input);

      if (!HarnessView.$is("Chosen")(view)) return;
      const listed = input.options.find((o) => o.kind === view.harness);

      if (listed !== undefined) expect(view.startable).toBe(MAY_START[listed.status]);

      // Setup is about the chosen Harness, never another.
      if (view.setup !== null) expect(view.setup.kind).toBe(view.harness);

      if (view.startable) expect(view.setup).toBeNull();
    });
  });

  test("with none ready the choice row explains every Harness; with one ready, a blocked choice says why", () => {
    forEveryCombination(DOMAINS, (input) => {
      const view = harnessViewOf(input);

      if (!HarnessView.$is("Chosen")(view)) return;
      const listed = input.options.find((o) => o.kind === view.harness);
      const someReady = input.options.some((o) => o.status === "ready");

      if (!someReady) expect(view.setup).toBeNull();
      else if (listed !== undefined && !MAY_START[listed.status])
        expect(view.setup?.kind).toBe(view.harness);
    });
  });

  test("a fork's Harness the report doesn't list may start; a picked one it doesn't list may not", () => {
    const options = report(probe("codex", "ready"));

    const fork = harnessViewOf({
      choice: { kind: "fork" },
      forkHarness: "claude",
      options,
      check: AvailabilityCheck.Reported(),
    });

    const picked = harnessViewOf({
      choice: { kind: "harness", harness: "claude" },
      forkHarness: null,
      options,
      check: AvailabilityCheck.Reported(),
    });

    expect(
      [fork, picked].map((v) => (HarnessView.$is("Chosen")(v) ? v.startable : v._tag))
    ).toEqual([true, false]);
  });

  test("a fork from a Harness this build doesn't know names it", () => {
    const view = harnessViewOf({
      choice: { kind: "fork" },
      forkHarness: "mystery",
      options: [],
      check: AvailabilityCheck.Reported(),
    });

    expect(view).toEqual(HarnessView.Unsupported({ kind: "mystery" }));
  });
});
