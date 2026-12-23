import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { ROOT } from "./checks.ts";

const CRAMPED = `export const f = (a: number) => {
  const b = a + 1;
  if (b > 2) return b;
  return a;
};
`;

const SPACED = `export const f = (a: number) => {
  const b = a + 1;

  if (b > 2) return b;

  return a;
};
`;

// Runs oxlint, oxfmt and the ratchet in turn: up to 20 s on a loaded macOS runner.
const TOOLS_TIMEOUT_MS = 120_000;

/** What the runner needs of the repo: itself, the ratchet, and the lint and format configs. */
const COPIED = [
  ".oxlintrc.json",
  "oxfmt.config.mts",
  "package.json",
  "tsconfig.base.json",
  "packages/lint-config",
  "tooling/.oxlintrc.json",
  "tooling/lint",
  "tooling/package.json",
  "tooling/quality",
  "tooling/tsconfig.json",
];

const INSTALLED = ["node_modules", "packages/lint-config/node_modules", "tooling/node_modules"];

/** A throwaway copy: a fixture in the real tree would break a lint or typecheck running beside it. */
const throwawayRepo = () => {
  const root = mkdtempSync(join(tmpdir(), "quality-run-"));

  for (const path of COPIED)
    cpSync(join(ROOT, path), join(root, path), {
      recursive: true,
      filter: (source) => basename(source) !== "node_modules",
    });

  for (const path of INSTALLED)
    if (existsSync(join(ROOT, path))) symlinkSync(join(ROOT, path), join(root, path), "junction");

  return root;
};

const run = (args: ReadonlyArray<string>) => {
  const root = throwawayRepo();
  const relative = "tooling/quality/fix-fixture.ts";
  const file = join(root, relative);

  writeFileSync(file, CRAMPED);

  const result = Bun.spawnSync(
    [process.execPath, join(root, "tooling/quality/run.ts"), ...args, relative],
    { cwd: root }
  );

  return {
    code: result.exitCode,
    failed: /^✖ .*$/m.exec(result.stderr.toString())?.[0] ?? null,
    text: readFileSync(file, "utf8"),
  };
};

test(
  "fix mode applies oxlint's autofixes (require-readable-spacing), then passes the ratchet",
  () => {
    expect(run([])).toEqual({ code: 0, failed: null, text: SPACED });
  },
  TOOLS_TIMEOUT_MS
);

test(
  "--check leaves the file alone and fails on the same violation",
  () => {
    expect(run(["--check"])).toEqual({ code: 1, failed: "✖ oxlint ratchet", text: CRAMPED });
  },
  TOOLS_TIMEOUT_MS
);
