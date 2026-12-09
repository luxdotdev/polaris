import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { diagnosticSourceMap, diagnosticSources } from "./diagnosticsSources.ts";

test("diagnostics maps keep only shipped, checked-in sources from the product and workspace packages", () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "polaris-diagnostics-sources-")));
  const root = join(scratch, "repository");
  const product = "apps/desktop/src/main/telemetry/nested/Crash.ts";
  const shared = "packages/client/src/connection.ts";
  const testOnly = "apps/desktop/src/main/unbundled.ts";
  const untracked = "apps/desktop/src/main/PrivateName.ts";
  const viaSymlink = "packages/client/src/outside.ts";
  const outside = join(scratch, "apps/desktop/src/main/Crash.ts");
  const dep = "apps/desktop/src/node_modules/@polaris/client/fake.ts";
  const otherApp = "apps/daemon/src/transport/serve.ts";
  const sourceBase = join(root, "apps/desktop/out/main");

  try {
    for (const file of [product, shared, testOnly, untracked, dep, otherApp]
      .map((path) => join(root, path))
      .concat(outside)) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "export const example = 1;");
    }

    symlinkSync(outside, join(root, viaSymlink));

    const map = diagnosticSourceMap(
      JSON.stringify({
        sources: [
          "../../src/main/telemetry/nested/Crash.ts",
          `../../../../${shared}`,
          ...[untracked, viaSymlink, dep, otherApp].map((path) => join(root, path)),
          outside,
        ],
        names: ["bundleSymbol"],
        sourcesContent: ["not needed"],
        mappings: "AAAAA",
      }),
      {
        root,
        sourceBase,
        checkedIn: new Set([product, shared, testOnly, viaSymlink, dep, otherApp]),
        app: "desktop",
      }
    );

    expect(map).toEqual({
      version: 3,
      sources: [product, shared, "", "", "", "", ""],
      names: [""],
      mappings: "AAAAA",
    });
    expect(diagnosticSources([{ map }])).toEqual([product, shared]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
