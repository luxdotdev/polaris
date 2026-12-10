import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DiffFileStatus } from "@polaris/protocol";
import { gen, property, type Gen } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { indexDiff } from "./diffIndex.ts";

const decoder = new TextDecoder();

const encoder = new TextEncoder();

interface GitOracle {
  readonly dir: string;
  readonly emptyTree: string;
  readonly blobOld: string;
  readonly blobNew: string;
  readonly blobRename: string;
  readonly blobBin: string;
  readonly run: (args: ReadonlyArray<string>, stdin?: Uint8Array) => Uint8Array;
}

let oracle: GitOracle | null = null;

const cleanRepo = () => {
  if (oracle !== null) {
    rmSync(oracle.dir, { recursive: true, force: true });
    oracle = null;
  }
};

process.on("exit", cleanRepo);

beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), "polaris-diffindex-prop-"));

  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
  };

  const run = (args: ReadonlyArray<string>, stdin?: Uint8Array): Uint8Array => {
    const proc = Bun.spawnSync(["git", ...args], { cwd: dir, env, stdin });

    if (proc.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${decoder.decode(proc.stderr)}`);
    }

    return proc.stdout;
  };

  run(["init", "-q", "-b", "main"]);

  const emptyTree = decoder
    .decode(run(["hash-object", "-t", "tree", "--stdin"], new Uint8Array()))
    .trim();

  const blobOld = decoder
    .decode(run(["hash-object", "-w", "--stdin"], encoder.encode("old-1\nold-2\n")))
    .trim();

  const blobNew = decoder
    .decode(run(["hash-object", "-w", "--stdin"], encoder.encode("new-1\nnew-2\nnew-3\n")))
    .trim();

  const blobRename = decoder
    .decode(run(["hash-object", "-w", "--stdin"], encoder.encode("r1\nr2\nr3\nr4\nr5\nr6\n")))
    .trim();

  const blobBin = decoder
    .decode(run(["hash-object", "-w", "--stdin"], new Uint8Array([0, 1, 2, 3, 255])))
    .trim();

  oracle = { dir, emptyTree, blobOld, blobNew, blobRename, blobBin, run };
});

afterAll(cleanRepo);

interface TreeEntry {
  readonly mode: "100644" | "100755";
  readonly blob: string;
  readonly name: string;
}

const makeTree = (entries: ReadonlyArray<TreeEntry>): string => {
  const git = oracle!;

  if (entries.length === 0) return git.emptyTree;
  const payload = entries.map((e) => `${e.mode} blob ${e.blob}\t${e.name}\0`).join("");

  return decoder.decode(git.run(["mktree", "-z"], encoder.encode(payload))).trim();
};

const diffTrees = (from: string, to: string): Uint8Array =>
  oracle!.run([
    "-c",
    "core.quotePath=true",
    "diff",
    "--no-color",
    "--no-ext-diff",
    "-M",
    from,
    to,
    "--",
  ]);

const assertRangesTile = (bytes: Uint8Array, files: ReturnType<typeof indexDiff>) => {
  let at = 0;

  for (const file of files) {
    expect(file.offset, "range-contiguous").toBe(at);
    expect(file.length, "range-positive").toBeGreaterThan(0);
    expect(decoder.decode(bytes.subarray(file.offset, file.offset + 11)), "range-header").toBe(
      "diff --git "
    );
    at = file.offset + file.length;
  }

  expect(at, "range-covers-all").toBe(bytes.length);
};

type ChangeKind = "added" | "deleted" | "modified" | "binary" | "mode-changed" | "renamed";

const safeChar = gen.constantFrom("a", "0", "7", '"', "\\", "\t", "\n", "\x01", "é", "中", "😀");

const fullChar = gen.oneOf(safeChar, gen.constantFrom(" ", "\r", "\v", "\f", "\x07", "\x08"));

const fileSpec = (charGen: Gen<string>) =>
  gen.record({
    stem: gen.array(charGen, { minLength: 1, maxLength: 5 }).map((cs) => cs.join("")),
    kind: gen.constantFrom<ChangeKind>(
      "added",
      "deleted",
      "modified",
      "binary",
      "mode-changed",
      "renamed"
    ),
  });

const buildPatch = (specs: ReadonlyArray<{ readonly stem: string; readonly kind: ChangeKind }>) => {
  const git = oracle!;
  const fromEntries: Array<TreeEntry> = [];
  const toEntries: Array<TreeEntry> = [];

  const expected: Array<{
    readonly path: string;
    readonly oldPath: string | null;
    readonly status: DiffFileStatus;
    readonly additions: number;
    readonly deletions: number;
    readonly binary: boolean;
  }> = [];

  for (const [i, spec] of specs.entries()) {
    const name = `f${i}${spec.stem}.txt`;

    if (spec.kind === "added") {
      toEntries.push({ mode: "100644", blob: git.blobNew, name });
      expected.push({
        path: name,
        oldPath: null,
        status: "added",
        additions: 3,
        deletions: 0,
        binary: false,
      });
    } else if (spec.kind === "deleted") {
      fromEntries.push({ mode: "100644", blob: git.blobOld, name });
      expected.push({
        path: name,
        oldPath: null,
        status: "deleted",
        additions: 0,
        deletions: 2,
        binary: false,
      });
    } else if (spec.kind === "modified") {
      fromEntries.push({ mode: "100644", blob: git.blobOld, name });
      toEntries.push({ mode: "100644", blob: git.blobNew, name });
      expected.push({
        path: name,
        oldPath: null,
        status: "modified",
        additions: 3,
        deletions: 2,
        binary: false,
      });
    } else if (spec.kind === "binary") {
      fromEntries.push({ mode: "100644", blob: git.blobOld, name });
      toEntries.push({ mode: "100644", blob: git.blobBin, name });
      expected.push({
        path: name,
        oldPath: null,
        status: "modified",
        additions: 0,
        deletions: 0,
        binary: true,
      });
    } else if (spec.kind === "mode-changed") {
      fromEntries.push({ mode: "100644", blob: git.blobOld, name });
      toEntries.push({ mode: "100755", blob: git.blobOld, name });
      expected.push({
        path: name,
        oldPath: null,
        status: "mode-changed",
        additions: 0,
        deletions: 0,
        binary: false,
      });
    } else {
      const oldName = `o${i}${spec.stem}.txt`;
      const newName = `n${i}${spec.stem}.txt`;

      // Unique content per index so git -M never pairs two renames across specs.
      const blob = decoder
        .decode(
          git.run(
            ["hash-object", "-w", "--stdin"],
            encoder.encode(`rename-${i}\na\nb\nc\nd\ne\nf\n`)
          )
        )
        .trim();

      fromEntries.push({ mode: "100644", blob, name: oldName });
      toEntries.push({ mode: "100644", blob, name: newName });
      expected.push({
        path: newName,
        oldPath: oldName,
        status: "renamed",
        additions: 0,
        deletions: 0,
        binary: false,
      });
    }
  }

  const bytes = diffTrees(makeTree(fromEntries), makeTree(toEntries));

  return { bytes, expected };
};

// Excludes space and \r/\v/\f/\a/\b (each pinned as a known bug below).
propTest(
  "indexDiff round-trips paths, statuses, counts and tiles ranges on real git diffs",
  { maxRuns: 50, timeout: 30_000 },
  property(gen.array(fileSpec(safeChar), { minLength: 1, maxLength: 3 }), (specs) => {
    const { bytes, expected } = buildPatch(specs);
    const files = indexDiff(bytes);

    expect(files.length, "file-count").toBe(expected.length);
    assertRangesTile(bytes, files);

    const byPath = new Map(files.map((f) => [f.path, f]));

    for (const want of expected) {
      const got = byPath.get(want.path);
      expect(got?.path, "path-roundtrip").toBe(want.path);
      expect(got?.oldPath, "old-path-roundtrip").toBe(want.oldPath);
      expect(got?.status, "status-matches").toBe(want.status);
      expect(got?.additions, "additions-match").toBe(want.additions);
      expect(got?.deletions, "deletions-match").toBe(want.deletions);
      expect(got?.binary, "binary-matches").toBe(want.binary);
    }
  })
);

propTest(
  "indexDiff tiles byte ranges on real git diffs for any filename",
  { maxRuns: 40, timeout: 30_000 },
  property(gen.array(fileSpec(fullChar), { minLength: 1, maxLength: 3 }), (specs) => {
    const { bytes, expected } = buildPatch(specs);
    const files = indexDiff(bytes);

    expect(files.length, "file-count-any-name").toBe(expected.length);
    assertRangesTile(bytes, files);
  })
);

test.failing("known bug: diffIndex-keeps-trailing-tab-on-space-paths", () => {
  const { bytes: plain } = buildPatch([{ stem: " ", kind: "added" }]);
  const { bytes: quoted } = buildPatch([{ stem: '" ', kind: "added" }]);
  expect([indexDiff(plain)[0]?.path, indexDiff(quoted)[0]?.path], "space-path-roundtrip").toEqual([
    "f0 .txt",
    'f0" .txt',
  ]);
});

test.failing("known bug: diffIndex-pathFromDiffLine-splits-on-escaped-quote-space", () => {
  const { bytes } = buildPatch([{ stem: '" ', kind: "deleted" }]);
  const files = indexDiff(bytes);
  expect(files[0]?.path, "escaped-quote-space-deleted").toBe('f0" .txt');
});

test.failing("known bug: diffIndex-missing-control-escapes", () => {
  for (const ch of ["\r", "\v", "\f", "\x07", "\x08"]) {
    const { bytes } = buildPatch([{ stem: ch, kind: "added" }]);
    const files = indexDiff(bytes);
    expect(files[0]?.path, "control-char-roundtrip").toBe(`f0${ch}.txt`);
  }
});
