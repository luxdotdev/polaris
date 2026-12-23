import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const write = (root: string, path: string, text: string) => writeFileSync(join(root, path), text);

test("nightly properties run in their owning workspace and a failure does not hide later workspaces", () => {
  const root = mkdtempSync(join(tmpdir(), "nightly-properties-"));

  try {
    for (const dir of ["tooling/ci", "tooling/test", "a/src", "b/src"]) {
      mkdirSync(join(root, dir), { recursive: true });
    }

    cpSync(
      join(import.meta.dir, "nightlyProperties.ts"),
      join(root, "tooling/ci/nightlyProperties.ts")
    );
    write(root, "a/package.json", "{}");
    write(root, "b/package.json", "{}");
    write(root, "a/src/first.prop.test.ts", "");
    write(root, "b/src/second.prop.slow.test.tsx", "");
    write(root, "b/src/ordinary.test.ts", "");
    write(root, "root.prop.test.ts", "");
    write(
      root,
      "tooling/test/watchdog.ts",
      `const files = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
       for (const file of files) {
         if (!(await Bun.file(file).exists())) process.exit(2);
         console.log("Ran property:", file);
       }
       if (files.some((file) => file.includes("first"))) process.exit(1);`
    );

    for (const args of [
      ["init", "--quiet"],
      ["add", "."],
    ]) {
      const git = Bun.spawnSync(["git", ...args], { cwd: root });

      if (git.exitCode !== 0) throw new Error(git.stderr.toString());
    }

    const run = Bun.spawnSync([process.execPath, "tooling/ci/nightlyProperties.ts"], { cwd: root });

    expect(run.exitCode).toBe(1);
    expect(
      run.stdout
        .toString()
        .split("\n")
        .filter((line) => line.startsWith("Ran property:"))
    ).toEqual([
      "Ran property: ./src/first.prop.test.ts",
      "Ran property: ./src/second.prop.slow.test.tsx",
      "Ran property: ./root.prop.test.ts",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
