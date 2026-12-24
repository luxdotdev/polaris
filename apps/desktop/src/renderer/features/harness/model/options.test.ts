import { describe, expect, test } from "bun:test";
import { HARNESS_CATALOGUE, type HarnessStatus, type PermissionMode } from "@polaris/protocol";
import {
  type AvailabilityReport,
  cardOptions,
  defaultHarness,
  fitSegments,
  harnessOptions,
  lastUsedOf,
  listedOptions,
  noneReady,
  otherCount,
  readyOn,
  reasonLine,
  switchPriority,
} from "./options.ts";

const ALL_MODES: ReadonlyArray<PermissionMode> = [
  "plan",
  "supervised",
  "auto-edits",
  "auto",
  "full-access",
];

const probe = (
  harness: string,
  status: HarnessStatus,
  version: string | null = "1.0.0",
  olderThanTested: string | null = null
) => ({
  harness,
  status,
  version,
  minVersion: "2.0.0",
  signInKind: null,
  olderThanTested,
  detail: status === "ready" ? null : "said the Harness",
  signInArgv: status === "not-installed" ? null : [harness, "login"],
  permissionModes: ALL_MODES,
});

const report = (...harnesses: ReadonlyArray<ReturnType<typeof probe>>): AvailabilityReport => ({
  harnesses,
  checkedAt: "2026-09-30T00:00:00.000Z",
});

const [first, second, third] = HARNESS_CATALOGUE;

describe("Harness options", () => {
  test("a usable version older than tested is ready and listed, with a quiet note", () => {
    const [claude] = harnessOptions(report(probe("claude", "ready", "2.1.272", "2.1.283")), []);

    expect(claude).toMatchObject({
      status: "ready",
      startable: true,
      listed: true,
      note: "older than tested (2.1.283)",
      setupLine: null,
    });
    expect(harnessOptions(report(probe("codex", "ready")), [])[0]?.note).toBeNull();
  });

  test("each option keeps the permission modes its Host reports; an older Host's offer all (ENG-1052)", () => {
    const cursor = {
      ...probe("cursor", "ready"),
      permissionModes: ["plan", "auto-edits"] as const,
    };

    const [reported] = harnessOptions(report(cursor), []);
    const [older] = harnessOptions(null, [first.capability]);

    expect(reported?.permissionModes).toEqual(["plan", "auto-edits"]);
    expect(older?.permissionModes).toEqual(ALL_MODES);
  });

  test("every Harness the Host reports appears, in its order, catalogue or not", () => {
    // Not the catalogue's order, so only the Host's own passes.
    const kinds = ["zed", ...HARNESS_CATALOGUE.map((e) => e.kind).toReversed()];
    const all = report(...kinds.map((kind) => probe(kind, "ready")));

    expect(harnessOptions(all, []).map((o) => o.kind)).toEqual(kinds);
  });

  test("an unknown kind shows by its name, with no docs", () => {
    const [zed] = harnessOptions(report(probe("zed", "not-installed")), []);

    expect(zed).toMatchObject({
      name: "zed",
      docsUrl: null,
      setupLine: "zed isn't installed on this host.",
    });
  });

  test("ready, needs sign-in and installed with an unchecked sign-in are listed; the rest are other", () => {
    const options = harnessOptions(
      report(
        probe(first.kind, "ready"),
        probe(second.kind, "needs-sign-in"),
        probe(third.kind, "not-installed"),
        probe("zed", "outdated"),
        probe("yak", "unknown"),
        probe("gnu", "unknown", null)
      ),
      []
    );

    expect(listedOptions(options).map((o) => o.kind)).toEqual([first.kind, second.kind, "yak"]);
    expect(otherCount(options)).toBe(3);
  });

  test("not installed: the catalogue's setup line and docs, and no sign-in", () => {
    const [option] = harnessOptions(report(probe(first.kind, "not-installed")), []);

    expect(option).toMatchObject({
      startable: false,
      listed: false,
      setupLine: first.setup.install,
      docsUrl: first.setup.docsUrl,
      signInArgv: null,
      permissionModes: ALL_MODES,
    });
  });

  test("not supported: the Host's own words, with no setup line, docs or start (ENG-1787)", () => {
    const [claude] = harnessOptions(report(probe("claude", "unsupported", null)), []);

    expect(claude).toMatchObject({
      startable: false,
      listed: false,
      setupLine: null,
      docsUrl: null,
      signInArgv: null,
      detail: "said the Harness",
    });
    expect(reasonLine(claude!)).toBe("Claude Code · not supported on this host");
  });

  test("Muse setup copy doesn't send users to a nonexistent guide", () => {
    const [missing] = harnessOptions(report(probe("muse", "not-installed")), []);
    const [outdated] = harnessOptions(report(probe("muse", "outdated", "1.4.27")), []);

    expect(missing).toMatchObject({
      setupLine:
        "Install Muse Code on this host with Meta's launcher at api.meta.ai/muse-launcher.sh.",
      docsUrl: null,
    });
    expect(outdated?.docsUrl).toBeNull();
    expect(outdated?.setupLine).toEndWith("Update it on this host.");
  });

  test("needs sign-in carries its own sign-in; outdated says what to do", () => {
    const [signIn, outdated] = harnessOptions(
      report(probe(first.kind, "needs-sign-in"), probe(second.kind, "outdated", "1.4.0")),
      []
    );

    expect(signIn).toMatchObject({
      listed: true,
      startable: false,
      setupLine: first.setup.signIn,
      signInArgv: [first.kind, "login"],
      permissionModes: ALL_MODES,
    });
    expect(outdated?.setupLine).toBe(
      `${second.name} 1.4.0 is older than 2.0.0, the oldest Polaris supports. See its setup guide.`
    );
    expect(outdated?.signInArgv).toBeNull();
  });

  test("without a report, the drivers the Daemon announces are listed, status unknown", () => {
    expect(harnessOptions(null, [second.capability, "git.diff"])).toMatchObject([
      { kind: second.kind, status: "unknown", startable: true, listed: true },
    ]);
  });

  test("the default is the first ready Harness, never one that isn't ready", () => {
    const options = harnessOptions(
      report(
        probe(first.kind, "outdated", "2.1.272"),
        probe(second.kind, "needs-sign-in"),
        probe(third.kind, "ready")
      ),
      []
    );

    expect(defaultHarness(options)).toBe(third.kind);
    expect(
      defaultHarness(harnessOptions(report(probe(first.kind, "needs-sign-in")), []))
    ).toBeNull();
    expect(defaultHarness(harnessOptions(report(probe(first.kind, "outdated")), []))).toBeNull();
    // An older Daemon can't say: its drivers are offered but nothing is pre-selected.
    expect(defaultHarness(harnessOptions(null, [first.capability]))).toBeNull();
    expect(defaultHarness([])).toBeNull();
  });

  test("with none ready, one that starts but can't report its sign-in is the default (ENG-1159)", () => {
    const unknown = harnessOptions(
      report(probe(first.kind, "needs-sign-in"), probe(second.kind, "unknown", "1.5.21")),
      []
    );

    expect(defaultHarness(unknown)).toBe(second.kind);
    expect(
      defaultHarness(
        harnessOptions(
          report(probe(second.kind, "unknown", "1.5.21"), probe(third.kind, "ready")),
          []
        )
      )
    ).toBe(third.kind);
  });

  test("none ready: every Harness says why in one line", () => {
    const options = harnessOptions(
      report(
        probe(first.kind, "outdated", "2.1.272"),
        probe(second.kind, "not-installed", null),
        probe(third.kind, "needs-sign-in", "1.18.33"),
        probe("zed", "unknown", null)
      ),
      []
    );

    expect(noneReady(options)).toBe(true);
    expect(options.map(reasonLine)).toEqual([
      `${first.name} 2.1.272 · needs 2.0.0 or newer`,
      `${second.name} · not installed`,
      `${third.name} 1.18.33 · needs sign-in`,
      "zed · couldn't check",
    ]);
    expect(noneReady(harnessOptions(report(probe(first.kind, "ready")), []))).toBe(false);
  });

  test("more than three ready: the three most recently used get cards, the rest are other", () => {
    const [a, b, c, d] = HARNESS_CATALOGUE;

    const options = harnessOptions(
      report(
        probe(a.kind, "ready"),
        probe(b.kind, "ready"),
        probe(c.kind, "ready"),
        probe(d.kind, "ready"),
        probe("zed", "not-installed")
      ),
      []
    );

    const lastUsed = new Map([
      [d.kind, "2026-09-30T10:00:00.000Z"],
      [b.kind, "2026-09-29T10:00:00.000Z"],
    ]);

    expect(cardOptions(options, lastUsed, null).map((o) => o.kind)).toEqual([
      d.kind,
      b.kind,
      a.kind,
    ]);
    expect(defaultHarness(options, lastUsed)).toBe(d.kind);
    expect(otherCount(options, cardOptions(options, lastUsed, null))).toBe(2);
    // The chosen one always keeps its card.
    expect(cardOptions(options, lastUsed, c.kind).map((o) => o.kind)).toEqual([
      d.kind,
      b.kind,
      c.kind,
    ]);
  });

  test("ready on N of M hosts", () => {
    const [ready] = harnessOptions(report(probe(first.kind, "ready")), []);
    const [not] = harnessOptions(report(probe(first.kind, "not-installed")), []);

    expect(readyOn([ready, not, undefined])).toBe("Ready on 1 of 3 hosts");
    expect(readyOn([ready])).toBe("Ready on 1 of 1 host");
  });

  test("last used is each harness's newest session", () => {
    const used = lastUsedOf([
      { harness: "claude", updatedAt: "2026-09-29T10:00:00.000Z" },
      { harness: "codex", updatedAt: "2026-09-28T10:00:00.000Z" },
      { harness: "claude", updatedAt: "2026-09-30T10:00:00.000Z" },
      { harness: "claude", updatedAt: "2026-09-27T10:00:00.000Z" },
    ]);

    expect([...used]).toEqual([
      ["claude", "2026-09-30T10:00:00.000Z"],
      ["codex", "2026-09-28T10:00:00.000Z"],
    ]);
  });

  test("the switch puts the current harness first, then ready ones by use", () => {
    const listed = listedOptions(
      harnessOptions(
        report(
          probe("a", "ready"),
          probe("b", "needs-sign-in"),
          probe("c", "ready"),
          probe("d", "ready")
        ),
        []
      )
    );

    const lastUsed = new Map([
      ["b", "2026-10-02T10:00:00.000Z"],
      ["d", "2026-10-01T10:00:00.000Z"],
    ]);

    expect(switchPriority(listed, lastUsed, "c")).toEqual(["c", "d", "a", "b"]);
    // A current harness that isn't listed still leads.
    expect(switchPriority(listed, lastUsed, "x")).toEqual(["x", "d", "a", "c", "b"]);
  });

  test("the switch shows the segments that fit beside More, one to three", () => {
    // Everything fits: no More.
    expect(fitSegments([100, 80], 40, 180)).toBe(2);
    // Three of five fit only with room for More.
    expect(fitSegments([100, 80, 90, 120, 90], 40, 310)).toBe(3);
    expect(fitSegments([100, 80, 90, 120, 90], 40, 309)).toBe(2);
    // Never more than three, however wide.
    expect(fitSegments([50, 50, 50, 50], 40, 1000)).toBe(3);
    // The current one stays even when nothing fits.
    expect(fitSegments([140, 80], 40, 100)).toBe(1);
  });
});
