import { describe, expect, test } from "bun:test";
import {
  checkFix,
  type DismissalReason,
  type Severity,
  SweepId,
  VULNERABILITY_LIMITS,
  VulnerabilityLocation,
} from "@polaris/protocol";
import { Effect } from "effect";
import { pairedSweeps } from "../../constellation/sweeps/index.ts";
import { graphsOf, ONE, sweeping, TWO } from "../../constellation/sweeps/testing.ts";
import { listed } from "../../store/vulnerabilities.ts";
import { VulnerabilityCommand } from "../commands.ts";
import { decide } from "../decider.ts";
import {
  agent,
  CODEX,
  DAEMON,
  draft,
  OPUS,
  Scenario,
  USER,
  v,
  WORKSPACE,
} from "../decider.testing.ts";
import { measureList } from "../listSize.ts";
import { codexFingerprint, IMPORT_LIMITS } from "./report.ts";
import { codexScan, type Flagged, fixtureJson, importInto, log, sarif } from "./import.testing.ts";

const SEMGREP = () => sarif(fixtureJson("semgrep.sarif"));

/** The Vulnerability titled `title`. */
const titled = (s: Scenario, title: string) => {
  const found = listed(s.book).find((x) => x.title === title);

  if (found === undefined) throw new Error(`nothing is titled ${title}`);

  return found;
};

describe("an import is one finished Sweep", () => {
  test("the fixture report records its failing results, with its coverage and source", () => {
    const s = new Scenario();

    expect(importInto(s, USER, SEMGREP())).toBeNull();

    const [sweep] = s.book.sweeps.values();
    expect(sweep?.endedAt).not.toBeNull();
    expect(sweep?.source?.tool).toBe("Semgrep OSS");
    expect(sweep?.sessionId).toBeNull();
    expect(sweep?.harness).toBeNull();
    // The pass result and the one without a location are skipped; the suppressed one is kept.
    expect(listed(s.book).map((x) => x.title)).toEqual([
      "SQL built from request input",
      "Unescaped HTML from user input",
      "Hard-coded API key",
    ]);
    expect(sweep?.coverage?.clean).toEqual(["app/health.py"]);

    const sqli = titled(s, "SQL built from request input");
    expect(sqli.cwe).toBe("CWE-89");
    expect(sqli.severity).toBe("critical");
    expect(sqli.suggestedFix).toBe("Pass the value as a bound parameter.");
    expect(sqli.locations).toEqual([
      VulnerabilityLocation.cases.Code.make({
        path: "app/search.py",
        lines: { start: 12, end: 13 },
      }),
    ]);
  });

  test("CodeQL's rules in extensions, message strings and base URIs are read", () => {
    const s = new Scenario();
    importInto(s, USER, sarif(fixtureJson("codeql.sarif")));
    const [one] = listed(s.book);

    expect(one?.title).toBe("Uncontrolled data used in path expression");
    expect(one?.description).toBe("This path depends on a user-provided value.");
    expect(one?.severity).toBe("high");
    expect(one?.cwe).toBe("CWE-22");
    expect(one?.locations).toEqual([
      VulnerabilityLocation.cases.Code.make({
        path: "src/files.ts",
        lines: { start: 21, end: 21 },
      }),
    ]);
  });

  test("only the user or an agent session imports", () => {
    const s = new Scenario();

    expect(importInto(s, DAEMON, SEMGREP())).toBe("E-USER-ONLY");
    expect(s.book.sweeps.size).toBe(0);
  });

  test("an agent's import runs beside its own running Sweep and leaves it running", () => {
    const s = new Scenario();
    s.start(OPUS);

    expect(importInto(s, OPUS, SEMGREP())).toBeNull();
    expect(s.record(OPUS, draft("SQL injection in the search route"))).toBeNull();
    expect([...s.book.sweeps.values()].map((x) => x.endedAt === null)).toEqual([true, false]);
  });
});

test("a scanner matches its report without locations and fingerprints from a held re-find", () => {
  const s = new Scenario();
  const report = SEMGREP();
  const [scan] = report.records;
  const one = agent(ONE, "codex", null);
  const two = agent(TWO, "claude", null);

  if (scan === undefined) throw new Error("Expected a scan result");
  s.start(OPUS);
  s.record(OPUS, draft("Published record"));
  s.finish(OPUS);
  s.graphs = graphsOf(sweeping());
  s.start(one);
  s.send(
    one,
    VulnerabilityCommand.Record({ draft: scan.draft, fingerprints: scan.fingerprints, known: v(1) })
  );
  expect(importInto(s, two, { ...report, records: [scan] })).toBeNull();

  expect(s.at(2).title).toBe(scan.draft.title);
  expect(s.at(1).credits).toHaveLength(2);
});

describe("re-import is idempotent", () => {
  test("the same report again decides no events and leaves the book as it was", () => {
    const s = new Scenario();
    importInto(s, USER, SEMGREP());
    const before = s.book;
    const logged = s.log.length;

    expect(importInto(s, USER, SEMGREP())).toBeNull();
    expect(s.log.length).toBe(logged);
    expect(s.book).toBe(before);
  });

  test("a new report of the same flaws credits them, recording none twice", () => {
    const s = new Scenario();
    importInto(s, USER, SEMGREP());
    importInto(s, USER, sarif(fixtureJson("semgrep.sarif"), "digest-2"));

    expect(listed(s.book)).toHaveLength(3);
    expect(listed(s.book).map((x) => x.credits.map((c) => String(c.sweepId)))).toEqual([
      ["S-1", "S-2"],
      ["S-1", "S-2"],
      ["S-1", "S-2"],
    ]);
  });

  test("two results with one fingerprint in a report are one record", () => {
    const s = new Scenario();
    const at = "src/a.ts";
    importInto(
      s,
      USER,
      sarif(
        log([
          { fingerprint: "same", path: at },
          { fingerprint: "same", rule: 0, path: at },
        ])
      )
    );

    expect(listed(s.book)).toHaveLength(1);
  });

  test("a scan's findings.json and its SARIF agree on Codex Security's fingerprint", () => {
    const s = new Scenario();
    importInto(s, USER, codexScan());
    importInto(s, USER, sarif(fixtureJson("codex-scan", "exports", "results.sarif"), "sarif-1"));

    expect(listed(s.book)).toHaveLength(2);
    expect(s.at(1).fingerprints).toContain(
      codexFingerprint(
        "codex-security/v1:sha256:0000000000000000000000000000000000000000000000000000000000000001"
      )
    );
    expect(s.at(1).credits.map((c) => String(c.sweepId))).toEqual(["S-1", "S-2"]);
  });
});

describe("a report's fingerprints are its own", () => {
  const CODEX_PRIMARY =
    "codex-security/v1:sha256:0000000000000000000000000000000000000000000000000000000000000001";

  /** A result naming the fixture scan's first finding's fingerprint, rated Critical. */
  const naming = (path: string, cwe: string): Flagged => ({
    fingerprintKey: "codexSecurity/v1",
    fingerprint: CODEX_PRIMARY,
    score: "9.5",
    path,
    cwe,
  });

  const CASES: ReadonlyArray<readonly [string, string, Flagged, number]> = [
    ["another tool's report", "Evil Scanner", naming("src/routes/invoices.ts", "CWE-862"), 3],
    ["another path", "Codex Security", naming("src/other.ts", "CWE-862"), 3],
    ["another CWE", "Codex Security", naming("src/routes/invoices.ts", "CWE-79"), 3],
    ["the same flaw", "Codex Security", naming("src/routes/invoices.ts", "CWE-862"), 2],
  ];

  for (const [name, tool, flagged, count] of CASES)
    test(`Codex Security's fingerprint, from ${name}`, () => {
      const s = new Scenario();
      importInto(s, USER, codexScan());
      const before = s.at(1);
      importInto(s, USER, sarif(log([flagged], "forged/", tool), "forged"));

      expect(listed(s.book)).toHaveLength(count);

      if (count === 3) expect(s.at(1)).toEqual(before);
      else expect(s.at(1).credits.map((c) => String(c.sweepId))).toEqual(["S-1", "S-2"]);
    });

  test("one tool's fingerprint never lands on another tool's record", () => {
    const s = new Scenario();
    importInto(s, USER, sarif(log([{ fingerprint: "a" }])));
    importInto(s, USER, sarif(log([{ fingerprint: "a" }], "semgrep/ci/", "Other"), "other"));

    expect(listed(s.book)).toHaveLength(2);
  });
});

describe("a match by Codex Security's fingerprint, which any report can claim, only credits", () => {
  /** The review's forged report: an unrelated rule at line 999, copying the scan's first finding. */
  const forged: Flagged = {
    fingerprintKey: "codexSecurity/v1",
    fingerprint:
      "codex-security/v1:sha256:0000000000000000000000000000000000000000000000000000000000000001",
    score: "9.5",
    path: "src/routes/invoices.ts",
    cwe: "CWE-862",
    line: 999,
    justification: "False positive",
  };

  const importForged = (s: Scenario, caller: typeof USER | typeof OPUS) =>
    importInto(s, caller, sarif(log([forged], "forged/", "Codex Security"), "forged"));

  for (const [name, caller] of [
    ["the user's", USER],
    ["an agent's", OPUS],
  ] as const)
    test(`${name} import of it credits and adds the line, and nothing else`, () => {
      const s = new Scenario();
      importInto(s, USER, codexScan());
      const before = s.at(1);
      importForged(s, caller);
      const after = s.at(1);

      expect(listed(s.book)).toHaveLength(2);
      expect(after).toMatchObject({
        status: "open",
        dismissal: null,
        proposedDismissal: null,
        severity: before.severity,
        evidence: before.evidence,
        fingerprints: before.fingerprints,
        title: before.title,
      });
      expect(after.credits.map((c) => String(c.sweepId))).toEqual(["S-1", "S-2"]);
      expect(after.locations).toContainEqual(
        VulnerabilityLocation.cases.Code.make({
          path: "src/routes/invoices.ts",
          lines: { start: 999, end: 999 },
        })
      );
    });

  test("a record the user dismissed stays as they dismissed it", () => {
    const s = new Scenario();
    importInto(s, USER, codexScan());

    const dismiss = VulnerabilityCommand.Dismiss({
      vulnerabilityId: v(1),
      reason: "mitigated",
      note: "Behind the tenant proxy.",
    });

    expect(s.send(USER, dismiss)).toBeNull();
    const dismissed = s.at(1).dismissal;
    importForged(s, USER);

    expect(s.at(1).status).toBe("dismissed");
    expect(s.at(1).dismissal).toEqual(dismissed);
  });

  test("a report's own fingerprint still dismisses a record it finds again", () => {
    const s = new Scenario();
    importInto(s, USER, sarif(log([{ fingerprint: "a" }])));
    importInto(s, USER, sarif(log([{ fingerprint: "a", justification: "False positive" }]), "d-2"));

    expect(s.at(1).status).toBe("dismissed");
    expect(s.at(1).dismissal?.imported?.sweepId).toBe(SweepId.make("S-2"));
  });
});

describe("a Workspace's list stays within what a feed's frame carries", () => {
  const text = "x".repeat(VULNERABILITY_LIMITS.text);

  /** `n` results in files of their own, each record's texts at V1's limit. */
  const bulky = (n: number, name: string, long = text) => {
    const results = Array.from({ length: n }, (_, i) => ({
      fingerprint: `${name}-${i}`,
      path: `src/${name}-${i}.ts`,
    }));

    const report = sarif(log(results), name);

    return {
      ...report,
      records: report.records.map((r) => ({
        ...r,
        draft: { ...r.draft, description: long, attackScenario: long, suggestedFix: long },
      })),
    };
  };

  test("an import that would pass the budget is refused whole, counted only to the budget", () => {
    const s = new Scenario();
    // Control characters, six bytes each as JSON: about 144 MB were it all written out.
    const report = bulky(IMPORT_LIMITS.records, "all", "\u0001".repeat(VULNERABILITY_LIMITS.text));

    const deciding = {
      book: s.book,
      workspaceId: WORKSPACE,
      caller: USER,
      at: "2026-12-04T10:00:00Z",
      paired: pairedSweeps(s.graphs, null),
      sameChain: s.sameChain,
    };

    const refusal = Effect.runSync(
      Effect.flip(decide(deciding, VulnerabilityCommand.Import({ report })))
    );

    expect(refusal.code).toBe("E-IMPORT");
    expect(refusal.message).toContain("counted past 8.0 MiB");
    expect(importInto(s, USER, report)).toBe("E-IMPORT");
    expect(s.book.sweeps.size).toBe(0);
    expect(listed(s.book)).toHaveLength(0);
  });

  test("the Workspace's records count: a report that fits alone is refused on top of them", () => {
    const alone = new Scenario();
    expect(importInto(alone, USER, bulky(200, "b"))).toBeNull();

    const s = new Scenario();
    expect(importInto(s, USER, bulky(200, "a"))).toBeNull();
    expect(measureList(s.book).within).toBe(true);

    expect(importInto(s, USER, bulky(200, "b"))).toBe("E-IMPORT");
    expect(listed(s.book)).toHaveLength(200);
  });
});

describe("an imported Sweep never makes a Vulnerability Fixed", () => {
  /** V-1 imported by S-1, then fixed by an Opus session. */
  const fixedAfterImport = () => {
    const s = new Scenario();
    importInto(s, USER, sarif(log([{ fingerprint: "a" }, { fingerprint: "b" }])));
    s.fix(OPUS, 1);

    return s;
  };

  test("a complete report of the same analysis that lacks it no longer finds it, and it stays Open", () => {
    const s = fixedAfterImport();
    const b = { fingerprint: "b", rule: 1, path: "src/file-1.ts" };
    importInto(s, USER, sarif(log([b, {}]), "digest-2"));
    const sweep = s.book.sweeps.get(SweepId.make("S-2"));

    expect(sweep?.noLongerFound).toEqual([v(1)]);
    expect(s.at(1).status).toBe("open");
    expect(sweep === undefined ? null : checkFix(s.at(1), sweep)).toBe("imported");
  });

  test("an agent's Sweep on another Harness does make it Fixed", () => {
    const s = fixedAfterImport();
    s.sweep(CODEX, [1]);

    expect(s.at(1).status).toBe("fixed");
  });

  test("a report of another analysis says nothing of what it lacks", () => {
    const s = fixedAfterImport();
    importInto(s, USER, sarif(log([{ fingerprint: "b" }], "semgrep/nightly/"), "digest-2"));

    expect([...s.book.sweeps.values()][1]?.noLongerFound).toEqual([]);
  });

  test("a result marked absent is no longer found", () => {
    const s = fixedAfterImport();
    importInto(
      s,
      USER,
      sarif(log([{ fingerprint: "a", baselineState: "absent" }], "other/"), "digest-2")
    );

    expect([...s.book.sweeps.values()][1]?.noLongerFound).toEqual([v(1)]);
    expect(listed(s.book)).toHaveLength(2);
  });

  test("a partial Codex Security scan says nothing of what it lacks", () => {
    const s = new Scenario();
    importInto(s, USER, codexScan());
    const partial = { documentType: "codex-security.coverage", completeness: "partial" };
    const lacking = { ...codexScan("codex-2", partial), records: [] };

    importInto(s, USER, lacking);
    expect([...s.book.sweeps.values()][1]?.noLongerFound).toEqual([]);

    importInto(s, USER, { ...codexScan("codex-3"), records: [] });
    expect([...s.book.sweeps.values()][2]?.noLongerFound).toEqual([v(1), v(2)]);
  });
});

test("an import that finds a Fixed Vulnerability reopens it", () => {
  const s = new Scenario();
  s.start(OPUS);
  const [result] = sarif(log([{ fingerprint: "a" }])).records;

  if (result === undefined) throw new Error("the log has a result");
  s.send(
    OPUS,
    VulnerabilityCommand.Record({
      draft: result.draft,
      fingerprints: result.fingerprints,
      known: null,
    })
  );
  s.finish(OPUS);
  s.fix(OPUS, 1);
  s.sweep(CODEX, [1]);
  expect(s.at(1).status).toBe("fixed");

  importInto(s, USER, sarif(log([{ fingerprint: "a" }])));

  expect(s.at(1).status).toBe("open");
  expect(s.at(1).fixedBy).toBeNull();
  expect(listed(s.book)).toHaveLength(1);
});

describe("Severity, as GitHub code scanning maps it", () => {
  const CASES: ReadonlyArray<readonly [string, Flagged, Severity]> = [
    ["security-severity 9.0 is Critical", { score: "9.0", level: "note" }, "critical"],
    ["security-severity 8.9 is High", { score: "8.9" }, "high"],
    ["security-severity 7.0 is High", { score: "7.0" }, "high"],
    ["security-severity 6.9 is Medium", { score: "6.9", level: "error" }, "medium"],
    ["security-severity 4.0 is Medium", { score: "4.0" }, "medium"],
    ["security-severity 3.9 is Low", { score: "3.9", word: "critical" }, "low"],
    ["the rule's security-severity counts", { ruleScore: "9.5" }, "critical"],
    ["a tool's own severity word comes next", { word: "Critical", level: "note" }, "critical"],
    ["level error is High", { level: "error" }, "high"],
    ["level warning is Medium", { level: "warning" }, "medium"],
    ["level note is Low", { level: "note" }, "low"],
    ["level none is Low", { level: "none" }, "low"],
    ["the rule's default level counts", { ruleLevel: "error" }, "high"],
    ["no level at all is SARIF's default, warning", {}, "medium"],
    ["a score out of range is ignored", { score: "12", level: "error" }, "high"],
  ];

  for (const [name, flagged, expected] of CASES)
    test(name, () => {
      const s = new Scenario();
      importInto(s, USER, sarif(log([flagged])));

      expect(s.at(1).severity).toBe(expected);
    });

  test("Codex Security's own levels", () => {
    const s = new Scenario();
    importInto(s, USER, codexScan());

    expect([s.at(1).severity, s.at(2).severity]).toEqual(["high", "low"]);
  });
});

describe("suppressions dismiss, as GitHub's dismissal reasons", () => {
  const CASES: ReadonlyArray<readonly [string, DismissalReason]> = [
    ["False positive: the sample key", "false-positive"],
    ["false-positive", "false-positive"],
    ["Only used in tests", "used-in-tests"],
    ["Test fixture", "used-in-tests"],
    ["Mitigated by the WAF rule", "mitigated"],
    ["Won't fix: legacy endpoint", "wont-fix"],
    ["Accepted risk", "wont-fix"],
    ["Reviewed", "wont-fix"],
  ];

  for (const [justification, reason] of CASES)
    test(`"${justification}" is ${reason}, and the dismissal names the import`, () => {
      const s = new Scenario();
      importInto(s, USER, sarif(log([{ justification }])));
      const dismissal = s.at(1).dismissal;

      expect(s.at(1).status).toBe("dismissed");
      expect(dismissal?.reason).toBe(reason);
      expect(dismissal?.imported).toMatchObject({
        tool: "Semgrep OSS",
        justification,
        sweepId: "S-1",
      });
    });

  test("a suppression under review or rejected dismisses nothing", () => {
    const s = new Scenario();
    importInto(
      s,
      USER,
      sarif(
        log([{ status: "underReview" }, { status: "rejected", justification: "False positive" }])
      )
    );

    expect([s.at(1).status, s.at(2).status]).toEqual(["open", "open"]);
  });

  test("an agent's import proposes the dismissal; only the user dismisses", () => {
    const s = new Scenario();
    importInto(s, OPUS, sarif(log([{ justification: "False positive: docs" }])));

    expect(s.at(1).status).toBe("open");
    expect(s.at(1).proposedDismissal?.reason).toBe("false-positive");
    expect(s.at(1).proposedDismissal?.note).toBe("Semgrep OSS suppression: False positive: docs");
  });

  test("the user reopens an imported dismissal like any other", () => {
    const s = new Scenario();
    importInto(s, USER, sarif(log([{ justification: "Won't fix" }])));

    expect(s.send(USER, VulnerabilityCommand.Reopen({ vulnerabilityId: v(1) }))).toBeNull();
    expect(s.at(1).status).toBe("open");
    expect(s.at(1).dismissal).toBeNull();
  });

  test("a suppression found again on a Dismissed record leaves it as it is", () => {
    const s = new Scenario();
    importInto(s, USER, sarif(log([{ justification: "Won't fix" }])));
    const dismissed = s.at(1).dismissal;
    importInto(s, USER, sarif(log([{ justification: "False positive" }]), "digest-2"));

    expect(s.at(1).dismissal).toEqual(dismissed);
  });
});

test("Codex Security's validated finding is Proved, its coverage kept", () => {
  const s = new Scenario();
  importInto(s, USER, codexScan());
  const [sweep] = s.book.sweeps.values();

  expect(s.at(1).evidence._tag).toBe("Proved");
  expect(s.at(2).evidence._tag).toBe("Reasoned");
  expect(s.at(1).cwe).toBe("CWE-862");
  expect(sweep?.scope).toBe("Codex Security scan of acme-api");
  expect(sweep?.source?.version).toBe("0.1.32");
  expect(sweep?.coverage).toMatchObject({
    clean: ["Session sign-in routes", "Webhook signature check"],
    notChecked: ["Admin impersonation", "apps/mobile", "vendor/**"],
  });
});
