import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import {
  AppVersion,
  CrashPackage,
  InstallationIdentityPublic,
  ProfileId,
  ProfileUpload,
  PROFILE_CONTENT_TYPE,
  SignedCrashReport,
  TELEMETRY_MAX_REPORT_BYTES,
  TelemetryChannel,
  crashSigningBytes,
  profileSigningBytes,
  sign,
  signEnvelope,
  toInstallationIdentityPublic,
  verifyEnvelope,
  verifyIdentity,
  verifySignatures,
  type CrashReport,
  type HourlyTelemetryReport,
  type InstallationKeyPair,
} from "@polaris/telemetry";
import {
  HOUR_MS,
  identityFiles,
  postRegistration,
  postTelemetry,
  queuedRegistration,
  reportQueue,
  type TelemetryFetch,
} from "@polaris/telemetry/send";
import { Option, Schema } from "effect";

const MAX_REQUESTS = 20;

const TIMEOUT_MS = 10_000;

const SMOKE_LABEL = "0.0.0-smoke";

const UNPUBLISHED_VERSION = "0.0.0";

const PROFILE_MIN_AGE_MS = 7 * 24 * HOUR_MS;

const API = "/api/telemetry/v1/";

const reportPath = `${API}reports`;

const usage = [
  "Usage: bun apps/site/scripts/telemetry-smoke.ts --base <origin> --version <published version> --channel <stable|nightly> [--identity-dir <private directory>]",
  "       bun apps/site/scripts/telemetry-smoke.ts --dry-run [--base <origin>]",
].join("\n");

function options() {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      base: { type: "string" },
      "dry-run": { type: "boolean" },
      version: { type: "string" },
      channel: { type: "string" },
      "identity-dir": { type: "string" },
    },
  });

  const dryRun = values["dry-run"] ?? false;
  const base = parseBase(values.base ?? (dryRun ? "https://telemetry.invalid" : ""));
  const identityDir = values["identity-dir"];

  if (dryRun) {
    if (identityDir !== undefined || values.version !== undefined || values.channel !== undefined) {
      throw new Error("Dry-run uses only a temporary identity and synthetic version");
    }

    return { base, dryRun, version: UNPUBLISHED_VERSION, channel: TelemetryChannel.make("stable") };
  }

  const version = Schema.decodeUnknownSync(AppVersion)(values.version);
  const channel = Schema.decodeUnknownSync(TelemetryChannel)(values.channel);

  if (
    version === UNPUBLISHED_VERSION ||
    version.includes("-nightly.") !== (channel === "nightly")
  ) {
    throw new Error("Supply a published version matching the channel");
  }

  return { base, dryRun, version, channel, identityDir };
}

function parseBase(value: string) {
  const base = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  const safeProtocol = base.protocol === "https:" || (loopback && base.protocol === "http:");

  if (!safeProtocol || base.href !== `${base.origin}/`) throw new Error("Expected an HTTP origin");

  return base;
}

type Options = ReturnType<typeof options>;

function budgetedFetch() {
  let count = 0;

  const request: TelemetryFetch = (url, init) => {
    if (count >= MAX_REQUESTS) throw new Error("Smoke request budget exhausted");
    count++;

    return fetch(url, { ...init, redirect: "error", credentials: "omit" });
  };

  return { request, count: () => count };
}

function checks(dryRun: boolean) {
  let failed = false;

  const check = async (label: string, action: () => Promise<{ ok: boolean; detail: string }>) => {
    try {
      const { ok, detail } = await action();
      console.log(`${ok ? "PASS" : "FAIL"} ${label}${dryRun ? " (dry-run)" : ""}: ${detail}`);
      failed ||= !ok;
    } catch {
      console.log(`FAIL ${label}: could not complete the check`);
      failed = true;
    }
  };

  return { check, failed: () => failed };
}

type Smoke = ReturnType<typeof checks> & {
  request: TelemetryFetch;
  base: URL;
  signal: AbortSignal;
};

function observeStatus(request: TelemetryFetch) {
  let status: number | undefined;

  const observed: TelemetryFetch = async (url, init) => {
    const response = await request(url, init);
    status = response.status;

    return response;
  };

  return {
    request: observed,
    detail: () => (status === undefined ? "no HTTP response" : `HTTP ${status}`),
  };
}

const postJson = (smoke: Smoke, path: string, body: string) =>
  smoke.request(new URL(path, smoke.base).href, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    signal: AbortSignal.any([smoke.signal, AbortSignal.timeout(TIMEOUT_MS)]),
  });

async function register(
  smoke: Smoke,
  root: string,
  keys: InstallationKeyPair,
  request = smoke.request
) {
  const observed = observeStatus(request);

  const work = queuedRegistration(
    reportQueue(join(root, "queue.json")),
    keys,
    Date.now,
    smoke.signal
  );

  const result = await postRegistration(
    observed.request,
    new URL(`${API}register`, smoke.base).href,
    keys,
    smoke.signal,
    Date.now,
    work
  );

  return { ok: result.outcome === "accepted", detail: observed.detail() };
}

async function requestReport(smoke: Smoke, path: string, body: string) {
  const observed = observeStatus(smoke.request);

  const result = await postTelemetry(
    observed.request,
    new URL(path, smoke.base).href,
    body,
    smoke.signal,
    Date.now()
  );

  return { ok: result.outcome === "accepted", detail: observed.detail() };
}

function reportFor(
  { version, channel }: Options,
  keys: InstallationKeyPair
): HourlyTelemetryReport {
  return {
    schemaVersion: 1,
    kind: "hourly",
    processKind: "daemon",
    origin: "live",
    installationId: keys.installationId,
    appVersion: version,
    channel,
    hour: new Date(Math.floor(Date.now() / HOUR_MS) * HOUR_MS - HOUR_MS)
      .toISOString()
      .replace(".000Z", "Z"),
    environment: { os: "linux", arch: "arm64", performanceClass: "low", harnesses: [] },
    histograms: {},
    usage: [],
    features: [],
    onboarding: [],
    errors: [],
  };
}

async function signedCrash(report: HourlyTelemetryReport, keys: InstallationKeyPair) {
  const crash: CrashReport = {
    tag: "crash-uncaught",
    processKind: report.processKind,
    appVersion: UNPUBLISHED_VERSION,
    channel: "stable",
    hour: report.hour,
    performanceClass: report.environment.performanceClass,
    frames: [
      {
        package: CrashPackage.make("@polaris/daemon"),
        file: "src/SYNTHETIC_SMOKE.ts",
        line: 1,
        column: 1,
        fn: "syntheticSmokeCrash",
      },
    ],
  };

  const signatures = await sign(crashSigningBytes(crash), keys);

  return SignedCrashReport.make({
    identity: toInstallationIdentityPublic(keys),
    report: crash,
    signatures,
  });
}

async function signedProfile(keys: InstallationKeyPair) {
  const blob = Buffer.from(Bun.gzipSync(randomBytes(256)));

  const unsigned = {
    identity: toInstallationIdentityPublic(keys),
    profileId: ProfileId.make(randomBytes(16).toString("hex")),
    byteLength: blob.byteLength,
    sha256Hex: createHash("sha256").update(blob).digest("hex"),
    expiresAtUnixSeconds: Math.floor(Date.now() / 1_000) + 90,
  };

  const signatures = await sign(profileSigningBytes(unsigned), keys);

  return { blob, upload: ProfileUpload.make({ ...unsigned, signatures }) };
}

async function expectRejection(smoke: Smoke, path: string, body: string, status: number) {
  const response = await postJson(smoke, path, body);
  await response.body?.cancel();

  return { ok: response.status === status, detail: `HTTP ${response.status} (expected ${status})` };
}

const decodeRegistration = Schema.decodeUnknownSync(
  Schema.fromJsonString(InstallationIdentityPublic)
);

const dryRegistration: TelemetryFetch = async (_url, init) =>
  new Response(null, { status: verifyIdentity(decodeRegistration(init.body)) ? 204 : 400 });

async function dryChecks(
  smoke: Smoke,
  root: string,
  keys: InstallationKeyPair,
  report: HourlyTelemetryReport
) {
  await smoke.check("registration and proof-of-work", async () => {
    const { ok } = await register(smoke, root, keys, dryRegistration);

    return { ok, detail: "locally verified the registration body; no POST" };
  });
  await smoke.check("hourly Report and exact retry", async () => {
    const envelope = await signEnvelope(report, keys);

    const wireVersionValid = Schema.is(AppVersion)(SMOKE_LABEL);

    return {
      ok: !wireVersionValid && verifyEnvelope(JSON.parse(JSON.stringify(envelope))),
      detail: `${SMOKE_LABEL} is not a wire version; verified one signed ${report.appVersion} envelope for both submissions`,
    };
  });
  await smoke.check("CPU Profile", async () => {
    const { upload } = await signedProfile(keys);

    return {
      ok: verifySignatures(profileSigningBytes(upload), upload.identity, upload.signatures),
      detail: `signed a request for ${upload.byteLength} bytes of gzip-compressed random data`,
    };
  });
  await smoke.check("synthetic crash", async () => {
    const crash = await signedCrash(report, keys);

    return {
      ok: verifySignatures(crashSigningBytes(crash.report), crash.identity, crash.signatures),
      detail: "signed one hardcoded synthetic frame",
    };
  });
}

async function liveReportChecks(
  smoke: Smoke,
  report: HourlyTelemetryReport,
  keys: InstallationKeyPair
) {
  const signed = await signEnvelope(report, keys);
  const body = JSON.stringify(signed);
  const tampered = JSON.stringify({ ...signed, report: { ...signed.report, origin: "seed" } });
  const oversized = body.padEnd(TELEMETRY_MAX_REPORT_BYTES + 1, " ");
  await smoke.check("hourly Report", () => requestReport(smoke, reportPath, body));
  await smoke.check("exact hourly Report retry", () => requestReport(smoke, reportPath, body));
  await smoke.check("tampered Report rejected", () =>
    expectRejection(smoke, reportPath, tampered, 401)
  );
  await smoke.check("oversized Report rejected", () =>
    expectRejection(smoke, reportPath, oversized, 413)
  );
}

async function liveCrashChecks(
  smoke: Smoke,
  report: HourlyTelemetryReport,
  keys: InstallationKeyPair
) {
  const path = `${API}crashes`;
  const crash = await signedCrash(report, keys);
  const body = JSON.stringify(crash);
  const unsigned = JSON.stringify({ report: crash.report, identity: crash.identity });
  const oversized = body.padEnd(TELEMETRY_MAX_REPORT_BYTES + 1, " ");
  await smoke.check("unsigned crash rejected", () => expectRejection(smoke, path, unsigned, 400));
  await smoke.check("unpublished synthetic crash rejected", () =>
    expectRejection(smoke, path, body, 422)
  );
  await smoke.check("oversized crash rejected", () => expectRejection(smoke, path, oversized, 413));
}

const decodePresign = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ url: Schema.String, headers: Schema.Record(Schema.String, Schema.String) })
  )
);

const decodeCode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ code: Schema.String }))
);

type Presign = ReturnType<typeof decodePresign>;

function validatePresign(responseBody: string, upload: ProfileUpload): Presign {
  const put = decodePresign(responseBody);
  const url = new URL(put.url);
  const headers = new Headers(put.headers);

  const expected = {
    "content-length": String(upload.byteLength),
    "content-type": PROFILE_CONTENT_TYPE,
    "if-none-match": "*",
    "x-amz-meta-sha256": upload.sha256Hex,
  };

  if (
    !/^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(url.origin) ||
    url.username ||
    url.password
  ) {
    throw new Error("Unexpected R2 origin");
  }

  if (!url.pathname.endsWith(`/${upload.identity.installationId}/${upload.profileId}`)) {
    throw new Error("Unexpected R2 object path");
  }

  if (!Object.entries(expected).every(([name, value]) => headers.get(name) === value)) {
    throw new Error("Presigned headers do not match the synthetic object");
  }

  return put;
}

function putProfile(smoke: Smoke, put: Presign, blob: Buffer<ArrayBuffer>, tamper: boolean) {
  const headers = new Headers(put.headers);

  if (tamper) headers.set("content-type", "application/octet-stream");

  return smoke.request(put.url, {
    method: "PUT",
    headers,
    body: blob,
    signal: AbortSignal.any([smoke.signal, AbortSignal.timeout(TIMEOUT_MS)]),
  });
}

async function checkProfilePut(smoke: Smoke, put: Presign, blob: Buffer<ArrayBuffer>) {
  // Check the changed header before creation, so If-None-Match can't mask a signature failure.
  await smoke.check("R2 PUT with changed Content-Type rejected", async () => {
    const response = await putProfile(smoke, put, blob, true);
    await response.body?.cancel();

    return { ok: response.status === 403, detail: `HTTP ${response.status} (expected 403)` };
  });
  await smoke.check("R2 PUT with signed headers", async () => {
    const response = await putProfile(smoke, put, blob, false);
    const expiry = response.headers.get("x-amz-expiration");
    await response.body?.cancel();

    return {
      ok: response.ok,
      detail: `HTTP ${response.status}; ${expiry === null ? "no x-amz-expiration header" : `x-amz-expiration: ${expiry}`}`,
    };
  });
}

interface ProfileCheckResult {
  put?: Presign;
}

async function liveProfileChecks(smoke: Smoke, keys: InstallationKeyPair, expectUpload: boolean) {
  const path = `${API}profiles`;
  const { blob, upload } = await signedProfile(keys);
  const tampered = JSON.stringify({ ...upload, byteLength: upload.byteLength + 1 });
  const result: ProfileCheckResult = {};

  await smoke.check("CPU Profile request with changed signed length rejected", () =>
    expectRejection(smoke, path, tampered, 401)
  );
  await smoke.check(
    expectUpload ? "CPU Profile presign" : "fresh CPU Profile registration rejected",
    async () => {
      const response = await postJson(smoke, path, JSON.stringify(upload));
      const body = await response.text();
      const detail = `HTTP ${response.status}`;

      if (expectUpload && response.status === 200) {
        result.put = validatePresign(body, upload);

        return { ok: true, detail };
      }

      const error = Option.getOrUndefined(decodeCode(body));

      const tooRecent =
        response.status === 403 && error?.code === "profile_registration_too_recent";

      return {
        ok: !expectUpload && tooRecent,
        detail: tooRecent
          ? `${detail} profile_registration_too_recent`
          : `${detail} (expected ${expectUpload ? "200" : "403 profile_registration_too_recent"})`,
      };
    }
  );

  if (result.put) await checkProfilePut(smoke, result.put, blob);
  else if (!expectUpload)
    console.log("SKIP R2 PUT: requires a synthetic registration at least seven days old");
}

async function persistentRoot(path: string, base: URL) {
  const dir = await realpath(path);
  const repo = await realpath(resolve(import.meta.dir, "../../.."));

  if (dir === repo || dir.startsWith(`${repo}${sep}`))
    throw new Error("Keep the identity outside the repository");

  await verifyPrivateDirectory(dir);
  const hostKey = createHash("sha256").update(base.origin).digest("hex");
  const root = join(dir, `polaris-telemetry-smoke-${hostKey}`);
  await mkdir(root, { recursive: true, mode: 0o700 });
  await verifyPrivateDirectory(root);

  return root;
}

async function verifyPrivateDirectory(path: string) {
  const facts = await lstat(path);

  if (!facts.isDirectory() || (facts.mode & 0o077) !== 0 || facts.uid !== process.getuid?.()) {
    throw new Error("Use a private directory you own (mktemp -d)");
  }
}

async function run(input: Options) {
  const persistent = input.identityDir !== undefined;

  const root =
    input.identityDir === undefined
      ? await mkdtemp(join(tmpdir(), "polaris-telemetry-smoke-"))
      : await persistentRoot(input.identityDir, input.base);

  const http = budgetedFetch();
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  try {
    const smoke: Smoke = {
      ...checks(input.dryRun),
      request: http.request,
      base: input.base,
      signal: controller.signal,
    };

    const identity = identityFiles(root, Date.now);
    const keys = await identity.getOrCreate();
    const report = reportFor(input, keys);

    console.log(
      `Synthetic Installation ID: ${keys.installationId}; Report hour: ${report.hour}; process: ${report.processKind}`
    );

    if (input.dryRun) {
      await dryChecks(smoke, root, keys, report);
    } else {
      await smoke.check("registration and proof-of-work", async () => {
        const result = await register(smoke, root, keys);

        if (persistent && result.ok && !identity.registered(keys.installationId)) {
          identity.markRegistered(keys.installationId);
        }

        return result;
      });
      await liveReportChecks(smoke, report, keys);
      await liveCrashChecks(smoke, report, keys);

      const aged =
        persistent &&
        identity.registered(keys.installationId) &&
        Date.now() - (await stat(join(root, "registered"))).mtimeMs >= PROFILE_MIN_AGE_MS;

      await liveProfileChecks(smoke, keys, aged);
    }

    console.log(`HTTP requests sent: ${http.count()}/${MAX_REQUESTS}`);

    return smoke.failed() || controller.signal.aborted ? 1 : 0;
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);

    if (!persistent) await rm(root, { recursive: true, force: true });
  }
}

function parseOptions() {
  try {
    return options();
  } catch {
    console.error(`FAIL invalid arguments\n${usage}`);

    return undefined;
  }
}

const input = parseOptions();

if (input === undefined) {
  process.exitCode = 2;
} else {
  try {
    process.exitCode = await run(input);
  } catch {
    console.error(
      "FAIL could not complete the smoke; check the private identity directory and local setup"
    );
    process.exitCode = 1;
  }
}
