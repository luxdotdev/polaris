import { newTempDir, removeTempDirSettled } from "../../platform/tempDir.testing.ts";
import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { autoInstrumentationEnvironment, prepareAutoInstrumentation } from "./index.ts";
import { appendNodeImport, instrumentationImport } from "../nodeOptions.ts";

const settings = { enabled: true, autoInstrument: "node", autoInstrumentOverride: false } as const;

const source = { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4319/otlp/test" };

const temp = async (run: (root: string) => Promise<void>) => {
  const root = newTempDir("p3-instrumentation-", { short: true });

  try {
    await run(root);
  } finally {
    await removeTempDirSettled(root);
  }
};

test("off, Deno and Bun select their requested runtime policy", () =>
  temp(async (root) => {
    const base = {
      checkout: root,
      cwd: root,
      source,
      settings,
      registerPath: "/unused/register.mjs",
    };

    expect(
      await autoInstrumentationEnvironment({
        ...base,
        settings: { ...settings, autoInstrument: "off" },
      })
    ).toEqual({});
    expect(
      await autoInstrumentationEnvironment({ ...base, settings: { ...settings, enabled: false } })
    ).toHaveProperty("NODE_OPTIONS");
    expect(await autoInstrumentationEnvironment({ ...base, runtime: "bun" })).toEqual({});
    expect(
      await autoInstrumentationEnvironment({
        ...base,
        settings: { ...settings, autoInstrument: "deno" },
      })
    ).toEqual({ OTEL_DENO: "true" });
    expect((await prepareAutoInstrumentation({ ...base, source: {} })).skipReason).toContain(
      "unavailable"
    );
  }));

for (const dependency of [
  "@opentelemetry/sdk-node",
  "@opentelemetry/sdk-trace-base",
  "@opentelemetry/sdk-trace-node",
  "@opentelemetry/sdk-trace",
  // A wrapper too: instrumenting beside it would lose Vercel's second exporter.
  "@vercel/otel",
]) {
  test(`skip ${dependency} in a parent manifest unless explicitly overridden`, () =>
    temp(async (root) => {
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({ devDependencies: { [dependency]: "1.0.0" } })
      );
      const cwd = join(root, "packages/app");
      await mkdir(cwd, { recursive: true });
      await writeFile(join(cwd, "package.json"), '{"name":"nested-app"}');

      const base = {
        checkout: root,
        cwd,
        source: { ...source, NODE_OPTIONS: "--no-warnings" },
        settings,
        registerPath: "/tmp/space here/register.mjs",
      };

      const result = await prepareAutoInstrumentation(base);
      expect(result.environment).toEqual({});
      expect(result.skipReason).toContain(dependency);

      const env = await autoInstrumentationEnvironment({
        ...base,
        settings: { ...settings, autoInstrumentOverride: true },
      });

      expect(env.NODE_OPTIONS).toBe(
        appendNodeImport("--no-warnings", instrumentationImport("/tmp/space here/register.mjs"))
      );
      expect(env.POLARIS_OTEL_SERVICE_NAME).toBe("nested-app");
    }));
}

test("unreadable manifest bounds fail closed instead of assuming no SDK", () =>
  temp(async (root) => {
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({
        dependencies: { "@opentelemetry/sdk-node": "0.300.0" },
        padding: "x".repeat(65536),
      })
    );

    const result = await prepareAutoInstrumentation({
      checkout: root,
      cwd: root,
      source,
      settings,
      registerPath: "/unused/register.mjs",
    });

    expect(result.environment).toEqual({});
    expect(result.skipReason).toContain("could not be checked");
  }));
