import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { filesWithoutLane } from "./lanes.ts";

const root = mkdtempSync(join(tmpdir(), "polaris-lanes-"));

afterAll(() => rmSync(root, { recursive: true, force: true }));

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

const pack = (name: string, script?: string) =>
  write(
    `packages/${name}/package.json`,
    JSON.stringify({ name: `@x/${name}`, scripts: script === undefined ? {} : { test: script } })
  );

const WATCHDOG = "bun ../../tooling/test/watchdog.ts";

write("package.json", JSON.stringify({ name: "x", workspaces: ["packages/*"] }));

pack("whole", `bun run build && ${WATCHDOG}`);

pack("narrow", `${WATCHDOG} --timeout 120000 scripts/one.slow.test.ts scripts/two`);

pack("dropped", WATCHDOG);

pack("scriptless");

write(
  ".github/workflows/ci.yml",
  `
jobs:
  test:
    strategy:
      matrix:
        part:
          - name: packages
            run: bunx turbo run test {0} --filter=!@x/narrow --filter=!@x/dropped
    steps:
      - run: \${{ matrix.part.run }}
      - run: bun tooling/test/watchdog.ts --bun-only ./scripts
  narrow:
    steps:
      - working-directory: packages/narrow
        run: bun run test --shard=1/4 --parallel=1
`
);

write(
  ".github/workflows/nightly.yml",
  `
jobs:
  test:
    steps:
      - run: bunx turbo run test --filter=@x/whole -- --tier=nightly
      - run: bunx turbo run test
      - run: bunx turbo run test -- --quarantined --tier=nightly
`
);

mkdirSync(join(root, "scripts"));

test.each([
  ["packages/whole/src/a.test.ts", true],
  ["packages/whole/src/a.slow.test.tsx", true],
  ["packages/whole/src/a.tear.ts", true],
  ["packages/whole/src/a.nightly.test.ts", true],
  ["packages/whole/src/a.testing.ts", true],
  ["scripts/a.test.ts", true],
  ["packages/narrow/scripts/two/a.slow.test.ts", true],
  // The data-write replay's gap: a package whose script names directories, and this isn't one.
  ["packages/narrow/scripts/three/a.test.ts", false],
  ["packages/narrow/src/a.nightly.test.ts", false],
  // Only the nightly runs this package's fast tier.
  ["packages/dropped/src/a.test.ts", false],
  ["packages/scriptless/src/a.test.ts", false],
  ["docs/a.test.ts", false],
  // `--bun-only` leaves out model tests.
  ["scripts/a.tear.ts", false],
])("%s has a lane: %p", (file, has) => {
  expect(filesWithoutLane(root, [file])).toEqual(has ? [] : [file]);
});

test("in this repository, a replay directory the spec's test script doesn't name has no lane", () => {
  const files = ["data-write-replay", "unlisted-replay"].map(
    (name) => `packages/spec/scripts/${name}/replay.slow.test.ts`
  );

  expect(filesWithoutLane(resolve(import.meta.dir, "../.."), files)).toEqual([files[1]!]);
});
