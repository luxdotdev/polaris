import { describe, expect, test } from "bun:test";
import {
  HarnessAvailability,
  HostHarnesses,
  Model,
  ModelId,
  type HarnessStatus,
} from "@polaris/protocol";
import { defaultHarness, harnessOptions, notReadyHarnesses, shortlist } from "./harness.ts";

const availability = (
  harness: string,
  status: HarnessStatus,
  more: Partial<Pick<HarnessAvailability, "version" | "minVersion" | "signInArgv" | "detail">> = {}
) =>
  HarnessAvailability.make({
    harness,
    status,
    version: more.version ?? null,
    minVersion: more.minVersion ?? "1.0.0",
    olderThanTested: null,
    signInKind: null,
    detail: more.detail ?? null,
    signInArgv: more.signInArgv ?? null,
  });

const report = (...entries: ReadonlyArray<HarnessAvailability>) =>
  HostHarnesses.make({ harnesses: entries, checkedAt: "2026-10-27T09:00:00Z" });

const model = (id: string, name: string, isDefault = false) =>
  Model.make({
    id: ModelId.make(id),
    name,
    description: null,
    efforts: [],
    defaultEffort: null,
    isDefault,
  });

describe("harnessOptions", () => {
  test("offers ready, needs-sign-in and installed-but-unchecked harnesses; those start but sign-in", () => {
    const options = harnessOptions(
      report(
        availability("claude", "ready"),
        availability("codex", "needs-sign-in"),
        availability("opencode", "not-installed"),
        availability("antigravity", "unknown", { version: "1.5.21" }),
        availability("cursor", "unknown"),
        availability("copilot", "outdated")
      )
    );

    expect(options.map((o) => [o.name, o.startable])).toEqual([
      ["Claude Code", true],
      ["Codex", false],
      ["Antigravity CLI", true],
    ]);
  });
});

describe("defaultHarness", () => {
  const options = harnessOptions(
    report(
      availability("claude", "ready"),
      availability("codex", "ready"),
      availability("opencode", "needs-sign-in")
    )
  );

  test("is the most recently used ready harness", () => {
    const lastUsed = new Map([
      ["claude", "2026-10-26T10:00:00Z"],
      ["codex", "2026-10-27T10:00:00Z"],
      ["opencode", "2026-10-27T12:00:00Z"],
    ]);

    expect(defaultHarness(options, lastUsed)).toBe("codex");
  });

  test("is the host's first ready one when none ran, and none when nothing is ready", () => {
    expect(defaultHarness(options, new Map())).toBe("claude");
    expect(
      defaultHarness(harnessOptions(report(availability("codex", "needs-sign-in"))), new Map())
    ).toBeNull();
  });
});

describe("the model shortlist", () => {
  const claude = [
    model("default", "Default (recommended)", true),
    model("claude-opus-5-5", "Opus 5.5"),
    model("claude-opus-5", "Opus 5"),
    model("claude-fable-5-1", "Fable 5.1"),
    model("claude-sonnet-5-5", "Sonnet 5.5"),
    model("claude-sonnet-4-5", "Sonnet 4.5"),
    model("claude-haiku-4-5", "Haiku 4.5"),
  ];

  test("keeps the newest of each family, hides Claude Code's default row", () => {
    const { top, more } = shortlist("claude", claude);

    expect(top.map((m) => m.name)).toEqual(["Opus 5.5", "Fable 5.1", "Sonnet 5.5", "Haiku 4.5"]);
    expect(more.map((m) => m.name)).toEqual(["Opus 5", "Sonnet 4.5"]);
  });

  test("always shows the harness's default model", () => {
    const codex = [
      model("a", "GPT-6.1-Sol"),
      model("b", "GPT-6-Astra"),
      model("c", "GPT-6-Luna"),
      model("d", "GPT-5.6-Terra"),
      model("e", "GPT-5-Mini", true),
    ];

    expect(shortlist("codex", codex).top.map((m) => m.id)).toEqual(["a", "b", "c", "e"]);
  });
});

describe("notReadyHarnesses", () => {
  test("with none ready, every harness says why and what to do on the host, missing ones too", () => {
    const signIn = availability("claude", "needs-sign-in", {
      version: "2.1.283",
      signInArgv: ["/opt/homebrew/bin/claude", "auth", "login"],
    });

    const old = availability("codex", "outdated", { version: "0.100.0", minVersion: "0.150.0" });

    expect(
      notReadyHarnesses(
        report(signIn, old, availability("opencode", "not-installed")),
        "Vega Studio"
      )
    ).toEqual([
      {
        kind: "claude",
        reason: "Claude Code 2.1.283 · needs sign-in",
        remedy: "Run /opt/homebrew/bin/claude auth login in a terminal on Vega Studio.",
        docsUrl: null,
      },
      {
        kind: "codex",
        reason: "Codex 0.100.0 · needs 0.150.0 or newer",
        remedy: "Update Codex on Vega Studio, then check again.",
        docsUrl: "https://developers.openai.com/codex/cli",
      },
      {
        kind: "opencode",
        reason: "OpenCode · not installed",
        remedy: "Install OpenCode on Vega Studio, then check again.",
        docsUrl: "https://opencode.ai/docs",
      },
    ]);
  });

  test.each([
    ["not-installed", null, "Muse Code · not installed", "Install"],
    ["outdated", "1.4.27", "Muse Code 1.4.27 · needs 1.4.28 or newer", "Update"],
  ] as const)(
    "Muse Code %s names Meta's launcher without a setup guide",
    (status, version, reason, verb) => {
      expect(
        notReadyHarnesses(
          report(availability("muse", status, { version, minVersion: "1.4.28" })),
          "Demo host"
        )
      ).toEqual([
        {
          kind: "muse",
          reason,
          remedy: `${verb} Muse Code on this host with Meta's launcher at api.meta.ai/muse-launcher.sh.`,
          docsUrl: null,
        },
      ]);
    }
  );

  test("one with no build for the host says so and offers nothing to install (ENG-1787)", () => {
    const detail = "Muse Code isn't supported on Windows hosts.";

    expect(
      notReadyHarnesses(report(availability("muse", "unsupported", { detail })), "Demo host")
    ).toEqual([
      {
        kind: "muse",
        reason: "Muse Code · not supported on this host",
        remedy: detail,
        docsUrl: null,
      },
    ]);
  });

  test("a ready harness has no reason to show", () => {
    expect(notReadyHarnesses(report(availability("claude", "ready")), "Vega Studio")).toEqual([]);
  });
});
