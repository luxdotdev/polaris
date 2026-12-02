import { describe, expect, test } from "bun:test";
import { HARNESS_CATALOGUE, type HarnessStatus, type PermissionMode } from "@polaris/protocol";
import {
  type AvailabilityReport,
  cardOptions,
  defaultHarness,
  harnessOptions,
  listedOptions,
  noneReady,
  otherCount,
  readyOn,
  reasonLine,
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

    const [reported, older] = harnessOptions(report(cursor, probe("claude", "ready")), []);

    expect(reported?.permissionModes).toEqual(["plan", "auto-edits"]);
    expect(older?.permissionModes).toContain("supervised");
  });

  test("every Harness the Host reports appears, in its order, catalogue or not", () => {
    const all = report(
      ...HARNESS_CATALOGUE.map((e) => probe(e.kind, "ready")),
      probe("zed", "ready")
    );

    expect(harnessOptions(all, []).map((o) => o.kind)).toEqual([
      ...HARNESS_CATALOGUE.map((e) => e.kind),
      "zed",
    ]);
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
});
