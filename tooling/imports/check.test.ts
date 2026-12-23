import { afterEach, beforeEach, expect, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let root: string;

const write = (path: string, text: string) => Bun.write(join(root, path), text);

const budgetFile = () => Bun.file(join(root, "tooling/imports/budget.json"));

const writeBudget = (
  polaris: number,
  dependencies: number,
  deferred?: { from: string; to: string; why: string }[]
) =>
  write(
    "tooling/imports/budget.json",
    JSON.stringify({ serve: { entry: "entry.ts", polaris, dependencies, deferred } })
  );

const deferOld = () =>
  writeBudget(2, 0, [{ from: "entry.ts", to: "old.ts", why: "Only on fatal error" }]);

function git(...args: string[]) {
  const result = Bun.spawnSync(["git", ...args], { cwd: root });

  if (!result.success) throw new Error(result.stderr.toString());
}

function run(...args: string[]) {
  const { exitCode, stdout, stderr } = Bun.spawnSync(
    [process.execPath, "tooling/imports/check.ts", ...args],
    { cwd: root, env: { ...process.env, GITHUB_BASE_REF: "main" } }
  );

  return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "polaris-import-test-"));

  for (const file of ["base.ts", "check.ts", "eager.ts", "graph.ts"]) {
    const destination = join(root, "tooling/imports", file);
    await cp(join(import.meta.dir, file), destination);
  }

  await write("entry.ts", 'import "./old.ts";');
  await write("old.ts", "console.log('old');");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test("a breach names the newly reachable subtree and its shortest static chain from the entry", async () => {
  await writeBudget(3, 0);
  // The leaf already exists on main; it was not reachable at startup there.
  await write("leaf.ts", "console.log('leaf');");
  git("init", "-b", "main");
  git("add", "entry.ts", "old.ts", "leaf.ts");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.com",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "Fixture"
  );
  await write("entry.ts", 'import "./old.ts"; import "./subtree.ts";');
  await write("old.ts", 'import "./subtree.ts";');
  await write("subtree.ts", 'import "./leaf.ts";');

  const result = run();
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toContain("polaris 4 / 3 (over limit)");
  expect(result.stdout).toContain("2 new modules since");
  expect(result.stdout).toContain("entry.ts -> subtree.ts\n    leaf.ts");
  expect(result.stdout).toContain("load it on first use");
});

test("dynamic imports and their descendants do not spend the budget", async () => {
  await writeBudget(2, 0);
  await write("entry.ts", 'import "./old.ts"; export const load = () => import("./lazy.ts");');
  await write("lazy.ts", 'import "./leaf.ts";');
  await write("leaf.ts", "throw Error('not evaluated by the check');");
  expect(run()).toEqual({
    exitCode: 0,
    stdout: "serve: polaris 2 / 2, dependencies 0 / 0\n",
    stderr: "",
  });
});

test("a checkout that has not built the docs bundle is still measured", async () => {
  await writeBudget(2, 0);
  await write(
    "entry.ts",
    'import "./old.ts"; export const load = () => import("./apps/daemon/docs.ts");'
  );
  await write(
    "apps/daemon/docs.ts",
    'import text from "../../packages/docs/dist/docs-bundle.json" with { type: "text" }; text;'
  );
  expect(run()).toEqual({
    exitCode: 0,
    stdout: "serve: polaris 2 / 2, dependencies 0 / 0\n",
    stderr: "",
  });
});

test("a reviewed require is excluded without hiding paths reached by other edges", async () => {
  await deferOld();
  await write("entry.ts", 'import "./shared.ts"; export const fatal = () => require("./old.ts");');
  await write("old.ts", 'import "./shared.ts";');
  await write("shared.ts", "console.log('shared');");
  const result = run("--report");
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("polaris 2 / 2");
  expect(result.stdout).not.toContain(" -> old.ts");
});

test.each([
  'void import("./old.ts");',
  'import "./old.ts"; export const fatal = () => require("./old.ts");',
])("a stale deferral fails for %s", async (entry) => {
  await deferOld();
  await write("entry.ts", entry);
  const result = run();
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Deferred require edge no longer exists: entry.ts -> old.ts");
});

test("--update lowers one limit without raising another even when it is exceeded", async () => {
  await writeBudget(1, 5);
  expect(run("--update").exitCode).toBe(1);
  const updated: unknown = await budgetFile().json();
  expect(updated).toEqual({ serve: { entry: "entry.ts", polaris: 1, dependencies: 0 } });
});

test("--report counts an exclusive cyclic subtree and leaves a shared import in place", async () => {
  await writeBudget(5, 0);
  await write("entry.ts", 'import "./old.ts"; import "./branch.ts";');
  await write("old.ts", 'import "./shared.ts";');
  const branch = 'import "./leaf.ts"; import "./shared.ts";';
  const leaf = 'import "./branch.ts";';
  await write("branch.ts", branch);
  await write("leaf.ts", leaf);
  await write("shared.ts", "console.log('shared');");
  const result = run("--report");
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain(
    `2 Polaris + 0 dependencies, ${branch.length + leaf.length} B: entry.ts -> branch.ts`
  );
  expect(result.stdout).not.toContain(" -> shared.ts");
});

test.each([
  ["a top-level await", 'export const { heavy } =\n  await import("./heavy.ts");'],
  ["a top-level promise", 'const loading = import("./heavy.ts");'],
  ["a top-level block", 'if (process.env.X !== "1") {\n  await import("./heavy.ts");\n}'],
  ["import.meta.require", 'const load = () => import.meta.require("./heavy.ts");'],
  ["createRequire", 'const heavy = createRequire(import.meta.url)("./heavy.ts");'],
  ["require of a name", 'const name = "./heavy.ts";\nconst heavy = require(name);'],
])("%s fails, though the count stays within the limit", async (_, source) => {
  await writeBudget(2, 0);
  await write("heavy.ts", "export const heavy = 1;");
  await write("old.ts", `${source}\nexport {};\n`);

  const { exitCode, stdout } = run();

  expect(stdout).toContain("polaris 2 / 2");
  expect(stdout).toContain("  old.ts: ");
  expect(exitCode).toBe(1);
});

test("imports that run on first use, types and comments pass", async () => {
  await writeBudget(2, 0);
  await write("heavy.ts", "export const heavy = 1;");
  await write(
    "old.ts",
    `// createRequire( and await import( in a comment
type Heavy = typeof import("./heavy.ts");
export type Also = import("./heavy.ts").Heavy;
export const load = async () => {
  const { heavy } = await import("./heavy.ts");
  return heavy;
};
export async function again() {
  return await import("./heavy.ts");
}
`
  );

  expect(run()).toMatchObject({ exitCode: 0 });
});
