import { expect, test } from "bun:test";
import { join } from "node:path";
import { binTargets, checkRepo, indexModes, nonExecutableBins } from "./executable.ts";

test("every bin target in the repo is tracked as 100755, so bun install leaves git status clean", () => {
  const { targets, failing } = checkRepo(join(import.meta.dir, "../.."));
  expect(targets.map((t) => t.path)).toContain("apps/daemon/src/main.ts");
  expect(failing).toEqual([]);
});

test("a bin target committed 644 or missing from the index fails", () => {
  const targets = [
    ...binTargets("apps/x/package.json", JSON.stringify({ name: "x", bin: "./src/cli.ts" })),
    ...binTargets("pkgs/y/package.json", JSON.stringify({ bin: { a: "bin/a.ts", b: "./b.ts" } })),
  ];

  const modes = indexModes(
    [
      "100644 df7d156729a80ae04fdec73cd6218085aea0b6c2 0\tapps/x/src/cli.ts",
      "100755 df7d156729a80ae04fdec73cd6218085aea0b6c2 0\tpkgs/y/bin/a.ts",
      "",
    ].join("\n")
  );

  expect(nonExecutableBins(targets, modes).map((t) => [t.name, t.path, t.mode])).toEqual([
    ["x", "apps/x/src/cli.ts", "100644"],
    ["b", "pkgs/y/b.ts", "untracked"],
  ]);
});
