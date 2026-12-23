import { newTempDir, removeTempDirSettled } from "../../platform/tempDir.testing.ts";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { executableOf } from "../../platform/executable.ts";
import { autoInstrumentationEnvironment } from "./index.ts";
import { buildInstrumentationAssets, instrumentationPlugin } from "./build.ts";
import { materializeInstrumentation } from "./assets.ts";
import { withTraceFixture } from "../testing.ts";

const settings = { enabled: true, autoInstrument: "node", autoInstrumentOverride: false } as const;

const temp = async (run: (root: string) => Promise<void>) => {
  const root = newTempDir("p3-instrumentation-", { short: true });

  try {
    await run(root);
  } finally {
    await removeTempDirSettled(root);
  }
};

const active = new Set<Bun.Subprocess>();

afterEach(async () => {
  for (const child of active) child.kill("SIGKILL");
  await Promise.all([...active].map((child) => child.exited));
});

async function runProbe(argv: string[], cwd: string, env: Record<string, string>) {
  const child = Bun.spawn(argv, {
    cwd,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });

  active.add(child);

  try {
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    return { code, stdout, stderr };
  } finally {
    active.delete(child);
  }
}

let bundled: ReturnType<typeof buildInstrumentationAssets> | undefined;

const buildOnce = () => (bundled ??= buildInstrumentationAssets());

test(
  "compiled executable materializes the bundled register without checkout dependencies",
  () =>
    temp(async (root) => {
      const entry = join(root, "probe.ts");
      await writeFile(
        entry,
        `import {bundledRegisterPath} from ${JSON.stringify(join(import.meta.dir, "assets.ts"))}; console.log(await bundledRegisterPath());`
      );
      const binary = join(root, process.platform === "win32" ? "probe.exe" : "probe");

      const plugin = await instrumentationPlugin(await buildOnce());

      const compiled = await Bun.build({
        entrypoints: [entry],
        compile: { outfile: binary },
        plugins: [plugin],
      });

      plugin.assertEmbedded();
      expect(compiled.logs.map((log) => log.message)).toEqual([]);
      expect(compiled.success).toBe(true);

      const { code, stdout, stderr } = await runProbe([binary], root, {
        POLARIS_HOME: join(root, "home"),
      });

      expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
      const registerPath = stdout.trim();

      const node = await runProbe(
        [
          executableOf("node"),
          "--import",
          pathToFileURL(registerPath).href,
          "-e",
          "console.log('standalone')",
        ],
        root,
        { POLARIS_OTEL_ENDPOINT: "http://127.0.0.1:1" }
      );

      expect({ code: node.code, stdout: node.stdout.trim(), stderr: node.stderr }).toEqual({
        code: 0,
        stdout: "standalone",
        stderr: "",
      });
    }),
  60_000
);

test(
  "bundled Node HTTP and fetch instrumentation keeps the server and its outgoing fetch in one parented trace",
  () =>
    withTraceFixture(async (f) => {
      const registerPath = await materializeInstrumentation(await buildOnce(), f.root);
      await writeFile(join(f.root, "package.json"), '{"name":"real-node-app"}');

      const upstream = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response("upstream-ok"),
      });

      try {
        const script = join(f.root, "app.mjs");
        await writeFile(
          script,
          `import http from 'node:http';
        const server = http.createServer(async (_req,res) => {
          res.end(await (await fetch('http://127.0.0.1:${upstream.port}/data')).text());
        });
        server.listen(0,'127.0.0.1',async () => {
          console.log(await (await fetch('http://127.0.0.1:'+server.address().port+'/hello')).text());
          server.close();
          server.closeAllConnections();
        });`
        );

        const env = await autoInstrumentationEnvironment({
          checkout: f.root,
          cwd: f.root,
          settings,
          source: { OTEL_EXPORTER_OTLP_ENDPOINT: f.endpoint!, NODE_OPTIONS: "--no-warnings" },
          registerPath,
        });

        const { code, stdout, stderr } = await runProbe(
          [executableOf("node"), script],
          f.root,
          env
        );

        expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
        expect(stdout.trim()).toBe("upstream-ok");
        const page = await Effect.runPromise(f.store.list(f.root));
        expect(page.total).toBeGreaterThan(0);

        const details = await Promise.all(
          page.traces.map((trace) => Effect.runPromise(f.store.get(f.root, trace.id)))
        );

        const spans = details.flatMap((detail) => detail.spans);
        expect(spans.some((span) => span.kind === "server")).toBe(true);
        expect(
          spans.some((span) => span.scope.name === "@opentelemetry/instrumentation-undici")
        ).toBe(true);
        expect(spans.every((span) => span.resource["service.name"] === "real-node-app")).toBe(true);
        const serverSpan = spans.find((span) => span.kind === "server")!;

        const childSpan = spans.find(
          (span) =>
            span.scope.name === "@opentelemetry/instrumentation-undici" &&
            span.parentId === serverSpan.id
        );

        expect(childSpan?.traceId).toBe(serverSpan.traceId);
        expect(new Set(spans.map((span) => span.traceId)).size).toBe(1);
      } finally {
        await upstream.stop(true);
      }
    }),
  60_000
);

test(
  "endpoint failure does not crash or hold a finite Node command open",
  () =>
    temp(async (root) => {
      const registerPath = await materializeInstrumentation(await buildOnce(), root);

      const env = await autoInstrumentationEnvironment({
        checkout: root,
        cwd: root,
        settings,
        source: { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:1" },
        registerPath,
      });

      const { code, stdout } = await runProbe(
        [
          executableOf("node"),
          "-e",
          "fetch('http://127.0.0.1:1').catch(()=>console.log('app survived'))",
        ],
        root,
        env
      );

      expect(code).toBe(0);
      expect(stdout.trim()).toBe("app survived");
    }),
  60_000
);
