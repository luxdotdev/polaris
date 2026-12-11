import type { PermissionMode } from "@polaris/protocol";
import { describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { harnessOptions } from "../../harness/model/options.ts";
import { HarnessView, harnessViewOf } from "./newSessionHarness.ts";

const MODES: ReadonlyArray<PermissionMode> = ["supervised", "auto-edits", "auto"];

const probe = (harness: string, status: "ready" | "needs-sign-in") => ({
  harness,
  status,
  version: "2.1.300",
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
  loading: [false, true],
  options: [
    [],
    report(probe("codex", "ready")),
    report(probe("codex", "ready"), probe("claude", "needs-sign-in")),
    report(probe("claude", "needs-sign-in")),
  ],
};

describe("harnessViewOf", () => {
  test("only a missing choice says checking or none ready; a fork without a source asks for one", () => {
    forEveryCombination(DOMAINS, (input) => {
      const view = harnessViewOf(input);

      if (HarnessView.$is("Checking")(view) || HarnessView.$is("NoneReady")(view))
        expect(input.choice).toBeNull();

      if (input.choice?.kind === "fork" && input.forkHarness === null)
        expect(view._tag).toBe("ChooseSource");
    });
  });

  test("a chosen or forked Harness the report says can't start is never startable, and says why unless none is ready", () => {
    forEveryCombination(DOMAINS, (input) => {
      const view = harnessViewOf(input);

      if (!HarnessView.$is("Chosen")(view)) return;
      const option = input.options.find((o) => o.kind === view.harness);
      const anyReady = input.options.some((o) => o.status === "ready");

      if (option !== undefined) expect(view.startable).toBe(option.startable);

      expect(view.setup).toBe(
        option !== undefined && !option.startable && anyReady ? option : null
      );
    });
  });

  test("a fork's Harness the report doesn't list may start; a picked one it doesn't list may not", () => {
    const options = report(probe("codex", "ready"));

    const fork = harnessViewOf({
      choice: { kind: "fork" },
      forkHarness: "claude",
      options,
      loading: false,
    });

    const picked = harnessViewOf({
      choice: { kind: "harness", harness: "claude" },
      forkHarness: null,
      options,
      loading: false,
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
      loading: false,
    });

    expect(view).toEqual(HarnessView.Unsupported({ kind: "mystery" }));
  });
});
