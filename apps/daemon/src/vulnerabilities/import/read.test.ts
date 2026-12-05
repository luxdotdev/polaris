import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  closeSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { Effect, Result } from "effect";
import { posixTest } from "../../platform/testing.ts";
import { loadImport } from "./index.ts";
import { FIXTURES, log } from "./import.testing.ts";
import { AGENT_ON_WINDOWS, openChecked } from "./read.ts";
import { IMPORT_LIMITS } from "./report.ts";

const agentTest = posixTest(
  "agent imports read beneath their roots through POSIX openat (ENG-1118)"
);

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "polaris-import-"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const load = (path: string, roots: ReadonlyArray<string> | null = null) =>
  Effect.runPromise(Effect.result(loadImport({ path, base: dir, roots, root: dir })));

/** The refusal's message; fails the test when the import was read. */
const refusal = async (path: string, roots: ReadonlyArray<string> | null = null) => {
  const result = await load(path, roots);

  if (Result.isSuccess(result)) throw new Error("the import was read");

  expect(result.failure.code).toBe("E-IMPORT");

  return result.failure.message;
};

describe("what an import reads", () => {
  test("a SARIF file, a relative path resolving against the base", async () => {
    cpSync(join(FIXTURES, "semgrep.sarif"), join(dir, "semgrep.sarif"));
    const result = await load("semgrep.sarif");

    expect(Result.isSuccess(result) && result.success.records.length).toBe(3);
  });

  test("a Codex Security scan directory, or its findings.json, reads the scan", async () => {
    cpSync(join(FIXTURES, "codex-scan"), join(dir, "scan"), { recursive: true });
    const fromDir = await load("scan");
    const fromFile = await load("scan/findings.json");

    for (const result of [fromDir, fromFile]) {
      expect(Result.isSuccess(result) && result.success.source.format).toBe("codex-security");
      expect(Result.isSuccess(result) && result.success.coverage.clean.length).toBe(2);
    }
  });

  test("a scan directory without findings.json reads its exported SARIF", async () => {
    mkdirSync(join(dir, "scan", "exports"), { recursive: true });
    cpSync(
      join(FIXTURES, "codex-scan", "exports", "results.sarif"),
      join(dir, "scan", "exports", "results.sarif")
    );
    const result = await load("scan");

    expect(Result.isSuccess(result) && result.success.source.tool).toBe("Codex Security");
  });

  test("the same content has the same digest; changed content a new one", async () => {
    const file = join(dir, "a.sarif");
    writeFileSync(file, JSON.stringify(log([{}])));
    const first = await load(file);
    const again = await load(file);
    writeFileSync(file, JSON.stringify(log([{}, {}])));
    const changed = await load(file);
    const digest = (r: typeof first) => (Result.isSuccess(r) ? r.success.source.digest : null);

    expect(digest(again)).toBe(digest(first));
    expect(digest(changed)).not.toBe(digest(first));
  });
});

describe("an import is refused whole", () => {
  test("a symlinked report", async () => {
    cpSync(join(FIXTURES, "semgrep.sarif"), join(dir, "real.sarif"));
    symlinkSync(join(dir, "real.sarif"), join(dir, "link.sarif"));

    expect(await refusal("link.sarif")).toContain("symlink");
  });

  test("a symlinked scan directory, or a symlinked file inside one", async () => {
    cpSync(join(FIXTURES, "codex-scan"), join(dir, "scan"), { recursive: true });
    symlinkSync(join(dir, "scan"), join(dir, "linked-scan"));
    expect(await refusal("linked-scan")).toContain("symlink");

    rmSync(join(dir, "scan", "coverage.json"));
    symlinkSync(join(FIXTURES, "codex-scan", "coverage.json"), join(dir, "scan", "coverage.json"));
    expect(await refusal("scan")).toContain("coverage.json is a symlink");
  });

  test("a file over the size cap", async () => {
    const file = join(dir, "huge.sarif");
    writeFileSync(file, "");
    truncateSync(file, IMPORT_LIMITS.bytes + 1);

    expect(await refusal("huge.sarif")).toContain("MiB");
  });

  test("a file that is not JSON, or not SARIF 2.1.0", async () => {
    writeFileSync(join(dir, "broken.sarif"), "{ not json");
    writeFileSync(join(dir, "old.sarif"), JSON.stringify({ version: "1.0.0", runs: [] }));

    expect(await refusal("broken.sarif")).toContain("not JSON");
    expect(await refusal("old.sarif")).toContain("not a SARIF 2.1.0 log");
  });

  test("a malformed Codex Security coverage.json, though the findings are fine", async () => {
    cpSync(join(FIXTURES, "codex-scan"), join(dir, "scan"), { recursive: true });
    writeFileSync(join(dir, "scan", "coverage.json"), JSON.stringify({ documentType: "other" }));

    expect(await refusal("scan")).toContain("coverage.json");
  });

  test("more results than an import takes", async () => {
    const many = Array.from({ length: IMPORT_LIMITS.records + 1 }, () => ({}));
    writeFileSync(join(dir, "many.sarif"), JSON.stringify(log(many)));

    expect(await refusal("many.sarif")).toContain(`at most ${IMPORT_LIMITS.records}`);
  });

  agentTest("a path outside the roots an agent may read", async () => {
    const inside = join(dir, "inside");
    mkdirSync(inside);
    cpSync(join(FIXTURES, "semgrep.sarif"), join(dir, "outside.sarif"));

    expect(await refusal("outside.sarif", [inside])).toContain("outside");
    expect(await refusal("inside/../outside.sarif", [inside])).toContain("outside");
  });

  agentTest("a scan directory whose exports, or a file in it, lead outside the roots", async () => {
    const scans = join(dir, "scans");
    const elsewhere = join(dir, "elsewhere");
    mkdirSync(join(scans, "scan"), { recursive: true });
    mkdirSync(join(elsewhere, "exports"), { recursive: true });
    cpSync(
      join(FIXTURES, "codex-scan", "exports", "results.sarif"),
      join(elsewhere, "exports", "results.sarif")
    );
    symlinkSync(join(elsewhere, "exports"), join(scans, "scan", "exports"));

    expect(await refusal(join(scans, "scan"), [scans])).toContain("exports is a symlink");

    // A directory on the way that points elsewhere: the file's real path is checked too.
    mkdirSync(join(elsewhere, "real-scan"));
    cpSync(
      join(FIXTURES, "codex-scan", "findings.json"),
      join(elsewhere, "real-scan", "findings.json")
    );
    symlinkSync(join(elsewhere, "real-scan"), join(scans, "via"));

    expect(await refusal(join(scans, "via", "findings.json"), [scans])).toContain("symlink");
  });

  agentTest("a root a user's symlink redirects, at it or above it, allows nothing", async () => {
    const elsewhere = join(dir, "elsewhere");
    mkdirSync(elsewhere);
    cpSync(join(FIXTURES, "semgrep.sarif"), join(elsewhere, "report.sarif"));
    const report = join(elsewhere, "report.sarif");

    // Beneath a root the system's own symlinks lead to (macOS's /var), the report is read.
    expect(Result.isSuccess(await load(report, [elsewhere]))).toBe(true);

    symlinkSync(sep, join(dir, "scans"));
    expect(await refusal(report, [join(dir, "scans")])).toContain("outside");

    symlinkSync(sep, join(dir, "home"));
    const redirected = join(dir, "home", elsewhere);
    expect(await refusal(join(redirected, "report.sarif"), [redirected])).toContain("outside");
  });

  test.if(process.platform === "win32")("an agent's import, on a Windows Host", async () => {
    cpSync(join(FIXTURES, "semgrep.sarif"), join(dir, "semgrep.sarif"));

    expect(await refusal("semgrep.sarif", [dir])).toContain(AGENT_ON_WINDOWS);
  });

  test("without O_NOFOLLOW (Windows), a symlink at the name is refused and a file is opened", () => {
    cpSync(join(FIXTURES, "semgrep.sarif"), join(dir, "real.sarif"));
    symlinkSync(join(dir, "real.sarif"), join(dir, "link.sarif"));

    expect(() => openChecked(join(dir, "link.sarif"))).toThrow("link.sarif is a symlink");
    closeSync(openChecked(join(dir, "real.sarif")));
  });

  test("nothing at the path", async () => {
    expect(await refusal("missing.sarif")).toContain("Can't import missing.sarif");
  });
});
