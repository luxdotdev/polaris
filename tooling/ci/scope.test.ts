/** CI's Scope step itself, on a stand-in diff: which jobs a pull request's files select. */
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Schema } from "effect";

const ROOT = resolve(import.meta.dir, "../..");

const Workflow = Schema.Struct({
  jobs: Schema.Struct({
    scope: Schema.Struct({
      steps: Schema.Array(
        Schema.Struct({ id: Schema.optional(Schema.String), run: Schema.optional(Schema.String) })
      ),
    }),
  }),
});

const workflow = Schema.decodeUnknownSync(Workflow)(
  Bun.YAML.parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"))
);

const script = workflow.jobs.scope.steps.find((step) => step.id === "scope")?.run ?? "exit 9";

const dir = mkdtempSync(join(tmpdir(), "polaris-scope-"));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const command = (name: string, body: string) => {
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
};

// The diff is the test's; Turborepo reports no affected package, as for a file outside them all.
command("git", 'printf "%s\\n" "$CHANGED"');

command("bunx", `echo '{"data":{"affectedPackages":{"items":[]}}}'`);

const scopeOf = (changed: string) => {
  const output = join(dir, `output-${Bun.hash(changed)}`);
  writeFileSync(output, "");

  const { exitCode, stderr } = Bun.spawnSync(["bash", "-c", script], {
    cwd: ROOT,
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      CHANGED: changed,
      EVENT: "pull_request",
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: join(dir, "summary"),
    },
  });

  if (exitCode !== 0) throw new Error(stderr.toString());

  return readFileSync(output, "utf8").trim().split("\n");
};

test.skipIf(process.platform === "win32").each([
  ["scripts/build-daemon.ts", true],
  ["scripts/daemonBundle.ts", true],
  // Reached through daemonBundle.ts.
  ["scripts/diagnosticsSources.ts", true],
  ["scripts/licenses.ts", false],
  ["README.md", false],
])("a change to only %s builds and smoke-tests the Daemon: %p", (changed, builds) => {
  expect(scopeOf(changed)).toContain(`binaries=${builds}`);
});
