import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AppVersion,
  CrashSignature,
  crashSignatureFromStack,
  decodeDiagnosticsBundle,
} from "@polaris/feedback";
import { Effect, Schema } from "effect";
import { createCrashSignatures, rendererCrashEntry } from "../crashes/index.ts";
import { CRASH_LOG, createCrashLog } from "../crashes/log.ts";
import { diagnosticsBundle } from "./diagnostics.ts";
import { createFeedbackSender } from "./index.ts";

const dirs: Array<string> = [];

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const HOME = "/Users/sam";

const RENDERER = CrashSignature.make("7f3ac21e0011223344556677889900aa");

const DAEMON = CrashSignature.make("00112233445566778899aabbccddeeff");

const PRELOAD_STACK = `Error: preload failed
    at load (${HOME}/Applications/Polaris.app/Contents/Resources/app.asar/out/preload/index.js:12:5)
    at Object.<anonymous> (/Applications/Polaris.app/Contents/Resources/app.asar/node_modules/@polaris/desktop/out/preload/index.js:1:1)`;

/** A crash log the way the app writes it, plus lines no Polaris code writes. */
const syntheticLog = () => {
  const dir = mkdtempSync(join(tmpdir(), "polaris-feedback-diag-"));

  dirs.push(dir);

  const log = createCrashLog({
    dir,
    version: "0.15.0",
    now: () => new Date("2026-12-15T09:00:00.000Z"),
  });

  log.write(rendererCrashEntry({ kind: "boundary", externalFrames: 2, signature: RENDERER }));
  log.write({
    process: "main",
    kind: "console-error",
    message: `ENOENT: no such file '${HOME}/code/acme-secret/src/app.ts' for sam@acme.dev on sams-mbp.local via https://build.acme-corp.com/x, also C:\\Users\\sam\\AppData\\x.log and 10.0.4.12 cfg{/etc/kims-box/x} at[/opt/kim-co/a] /srv/a,kimsecret/b /srv/q\`kimtick'kimquote build.kim-corp.corp`,
    detail: { source: "app://polaris/assets/index-3f2a.js", line: 4 },
  });
  log.write({
    process: "main",
    kind: "console-error",
    message: "a Visualization frame threw: kim@other.dev",
    detail: { source: "app://polaris/frame/abc", line: 1 },
  });
  log.write({
    process: "main",
    kind: "console-error",
    message: "an extension's page threw at /opt/vendor/thing.js",
    detail: { source: "https://vendor.example.com/x.js", line: 1 },
  });
  log.write({
    process: "main",
    kind: "preload-error",
    message: `Cannot find module '${HOME}/x'`,
    stack: PRELOAD_STACK,
    detail: { preload: "index.js" },
  });
  log.write({
    process: "main",
    kind: "render-process-gone",
    message: "The renderer process ended: crashed",
    detail: { reason: "crashed", exitCode: 11 },
  });
  appendFileSync(join(dir, CRASH_LOG), "not json at /Users/sam/secret\n");
  appendFileSync(
    join(dir, CRASH_LOG),
    `${JSON.stringify({ process: "main", kind: "made-up", message: "sam@acme.dev" })}\n`
  );

  return dir;
};

const LEAKS = [
  "/Users",
  "sam@",
  "kim@",
  "acme",
  "sams-mbp",
  "C:\\\\",
  "AppData",
  "10.0.4.12",
  "vendor",
  "Visualization",
  "stack",
  "app.asar",
  "/opt",
  "/etc",
  "kim",
  ".corp",
];

test("the uploaded bundle holds only Polaris's lines, scrubbed, and recent signatures", async () => {
  const dir = syntheticLog();
  const kept = createCrashSignatures(dir);

  kept.add(DAEMON);
  const uploads: Array<string> = [];

  const { submit } = createFeedbackSender({
    context: () => ({
      appVersion: AppVersion.make("0.15.0"),
      channel: "nightly",
      client: "desktop",
      os: "darwin",
      arch: "arm64",
      performanceClass: "high",
    }),
    account: () => null,
    diagnostics: () =>
      diagnosticsBundle({
        logsDir: dir,
        redaction: { home: HOME, secrets: [] },
        hostname: "sams-mbp.local",
        recentSignatures: kept.recent,
      }),
    fetch: async (url, init) => {
      if (init.method === "GET")
        return Response.json({ challenge: `1765792800000.${"a".repeat(32)}.${"b".repeat(64)}` });

      if (url.includes("/diagnostics/")) uploads.push(await new Response(init.body).text());

      return url.includes("/diagnostics/")
        ? new Response(null, { status: 204 })
        : Response.json({ id: "fb_0123456789" }, { status: 202 });
    },
    development: false,
    solve: async () => ({ nonce: 0, difficultyBits: 17 }),
    solveBundle: async () => ({ nonce: 0, difficultyBits: 17 }),
  });

  await Effect.runPromise(
    submit({
      text: "It crashed.",
      view: "review",
      includeDiagnostics: true,
      sender: { kind: "anonymous" },
    })
  );

  expect(uploads).toHaveLength(1);
  const body = uploads[0]!;

  for (const leak of LEAKS)
    expect({ leak, found: body.includes(leak) }).toEqual({ leak, found: false });

  const bundle = decodeDiagnosticsBundle(JSON.parse(body));

  expect(bundle.logTail.map((line) => decodeJson(line))).toEqual([
    {
      at: "2026-12-15T09:00:00.000Z",
      version: "0.15.0",
      platform: process.platform,
      process: "renderer",
      kind: "boundary",
      message: "Renderer crash (boundary)",
      externalFrames: 2,
      signature: RENDERER,
    },
    {
      at: "2026-12-15T09:00:00.000Z",
      version: "0.15.0",
      platform: process.platform,
      process: "main",
      kind: "console-error",
      message:
        "ENOENT: no such file [path] for [email] on [host] via [url] also [path] and [ip] [path] [path] [path] [path] [host]",
    },
    {
      at: "2026-12-15T09:00:00.000Z",
      version: "0.15.0",
      platform: process.platform,
      process: "main",
      kind: "preload-error",
      message: "Cannot find module [path]",
    },
    {
      at: "2026-12-15T09:00:00.000Z",
      version: "0.15.0",
      platform: process.platform,
      process: "main",
      kind: "render-process-gone",
      message: "The renderer process ended: crashed",
      reason: "crashed",
      exitCode: 11,
    },
  ]);

  const preload = crashSignatureFromStack(PRELOAD_STACK);

  if (preload === null) throw new Error("the preload stack has no Crash Signature");
  expect(bundle.recentCrashSignatures).toEqual([DAEMON, preload, RENDERER]);
});
