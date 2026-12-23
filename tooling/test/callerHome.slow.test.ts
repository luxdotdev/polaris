import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");

const HELPER = join(ROOT, "apps/daemon/src/harness/acp/testing/callerHome.ts");

test("under the watchdog a live test finds its caller's sign-in, and the next file doesn't", () => {
  const dir = mkdtempSync(join(tmpdir(), "caller-home-"));
  const home = join(dir, "caller");

  // What a Harness child sees of the sign-in, as cursor-agent's `status` does.
  const probe = (out: string) =>
    `const child = Bun.spawnSync(["sh", "-c", 'cat "$HOME/.harness/auth"'], { env: process.env });
  require("node:fs").writeFileSync(${JSON.stringify(join(dir, out))}, child.stdout.toString());`;

  try {
    mkdirSync(join(home, ".harness"), { recursive: true });
    writeFileSync(join(home, ".harness/auth"), "signed in");
    writeFileSync(
      join(dir, "a.test.ts"),
      `import { afterAll, test } from "bun:test";
import { useCallerHome } from ${JSON.stringify(HELPER)};
afterAll(useCallerHome());
test("live", () => {
  ${probe("live")}
});
`
    );
    writeFileSync(
      join(dir, "b.test.ts"),
      `import { test } from "bun:test";
test("ordinary", () => {
  ${probe("ordinary")}
});
`
    );

    const { exitCode, stderr } = Bun.spawnSync(
      [process.execPath, join(ROOT, "tooling/test/watchdog.ts"), "--bun-only", "--parallel=1"],
      { cwd: dir, env: { ...process.env, HOME: home, POLARIS_TEST_CALLER_HOME: undefined } }
    );

    expect(stderr.toString()).toContain("2 pass");
    expect(exitCode).toBe(0);
    expect(readFileSync(join(dir, "live"), "utf8")).toBe("signed in");
    expect(readFileSync(join(dir, "ordinary"), "utf8")).toBe("");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

test("only live nightly tests take the caller's home", () => {
  const { stdout } = Bun.spawnSync(
    ["git", "grep", "-lE", "POLARIS_TEST_CALLER_HOME|testing/callerHome", "--", "*.ts", "*.tsx"],
    { cwd: ROOT }
  );

  const others = stdout
    .toString()
    .trim()
    .split("\n")
    .filter((path) => !path.endsWith(".nightly.test.ts") && !path.startsWith("tooling/test/"));

  expect(others).toEqual(["apps/daemon/src/harness/acp/testing/callerHome.ts"]);
});
