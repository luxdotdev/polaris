import { expect, test } from "bun:test";
import { crashSignatureFromFrames, crashSignatureFromStack } from "@polaris/feedback";
import {
  crashSourceLocation,
  EXTERNAL_CRASH_FRAME,
  scrubCrashStack,
  type CrashReport,
  type ResolveCrashPosition,
  sign,
} from "@polaris/telemetry";
import { crashesRoute } from "./crashes";
import {
  corrupt,
  expectOnlyAxiomRow,
  fakeAxiom,
  fakeStore,
  identity,
  IP,
  NOW,
  registration,
  request,
  signed,
} from "./test-fixtures";

const crash: CrashReport = {
  tag: "crash-uncaught",
  processKind: "daemon",
  appVersion: "1.2.3",
  channel: "stable",
  performanceClass: "low",
  hour: "2026-12-09T10:00:00Z",
  frames: [
    {
      package: "@polaris/daemon",
      file: "src/engine/session.ts",
      line: 200,
      column: 10,
      fn: "restart",
    },
  ],
};

async function signCrash(report: CrashReport) {
  const bytes = new TextEncoder().encode(
    JSON.stringify([
      "polaris.telemetry.crash.v1",
      report.tag,
      report.processKind,
      report.appVersion,
      report.channel,
      report.performanceClass,
      report.hour,
      report.frames.map(({ package: pkg, file, line, column, fn }) => [
        pkg,
        file,
        line,
        column,
        fn,
      ]),
    ])
  );

  return { identity: registration, report, signatures: await sign(bytes, identity) };
}

const envelope = await signCrash(crash);

function setup({ registered = true, released = true, admit = true } = {}) {
  const { store, keys } = fakeStore();
  const { ingest, writes } = fakeAxiom();

  if (registered) keys.set(identity.installationId, identity.publicKeys);

  return {
    post: crashesRoute({
      store,
      ingest,
      admit: async () => admit,
      released: async () => released,
      now: () => NOW,
    }),
    writes,
  };
}

test("an authenticated crash stack goes exclusively to the crash dataset with its Crash Signature, without the IP or envelope", async () => {
  const { post, writes } = setup();
  const crashSignature = crashSignatureFromFrames(crash.frames);

  expect(crashSignature).toMatch(/^[0-9a-f]{32}$/);
  expect((await post(request(envelope))).status).toBe(204);
  expect((await post(request(envelope))).status).toBe(204);
  expectOnlyAxiomRow(writes, "telemetry-crashes", {
    ...crash,
    crashSignature,
    installationId: identity.installationId,
  });
});

test("an external-only crash stack is stored without a Crash Signature", async () => {
  const { post, writes } = setup();
  const externalCrash: CrashReport = { ...crash, frames: [EXTERNAL_CRASH_FRAME] };

  expect((await post(request(await signCrash(externalCrash)))).status).toBe(204);
  expectOnlyAxiomRow(writes, "telemetry-crashes", {
    ...externalCrash,
    installationId: identity.installationId,
  });
});

test("a V8 dotted/bound stack scrubbed through scrubCrashStack ingests the same Crash Signature as raw stack hashing", async () => {
  const locate: ResolveCrashPosition = (location, position) => {
    const match = /(?:^|\/)((?:apps|packages)\/[a-z0-9-]+\/src\/.+)$/.exec(location);
    const mapped = match?.[1] ? crashSourceLocation(match[1]) : null;

    return mapped ? { ...mapped, ...position } : null;
  };

  const message = "session fault";

  const plainStack = [
    `TypeError: ${message}`,
    "    at dispatch (/Users/alice/polaris/apps/daemon/src/engine/session.ts:81:4)",
    "    at runTurn (/Users/alice/polaris/apps/daemon/src/engine/turns.ts:204:9)",
  ].join("\n");

  const dottedStack = [
    `TypeError: ${message}`,
    "    at Object.dispatch (/home/bob/polaris/apps/daemon/src/engine/session.ts:142:3)",
    "    at bound SessionEngine.runTurn [as run] (/home/bob/polaris/apps/daemon/src/engine/turns.ts:310:27)",
  ].join("\n");

  const frames = scrubCrashStack({ stack: dottedStack, message }, locate);
  const scrubbedCrash: CrashReport = { ...crash, frames };
  const expectedSig = crashSignatureFromStack(plainStack);
  const { post, writes } = setup();

  expect(expectedSig).not.toBeNull();
  expect((await post(request(await signCrash(scrubbedCrash)))).status).toBe(204);
  expectOnlyAxiomRow(writes, "telemetry-crashes", {
    ...scrubbedCrash,
    crashSignature: expectedSig,
    installationId: identity.installationId,
  });
});

const frame = {
  package: "@polaris/daemon",
  file: "src/engine/session.ts",
  line: 200,
  column: 10,
  fn: "restart",
};

test.each([
  { ...crash, message: IP },
  { ...crash, tag: IP },
  { ...crash, frames: [{ ...frame, package: "user-project" }] },
  { ...crash, frames: [{ ...frame, file: "/Users/private.ts" }] },
  { ...crash, frames: [{ ...frame, file: "src/../private.ts" }] },
  { ...crash, frames: [{ ...frame, fn: "user full name" }] },
  { ...crash, frames: [{ ...frame, file: `src/${"s".repeat(114)}.ts` }] },
  { ...crash, frames: [{ ...frame, fn: "f".repeat(121) }] },
  { ...crash, frames: [{ ...frame, file: "src/a:b.ts" }] },
  { ...crash, frames: [{ ...frame, package: "external" }] },
  { ...crash, frames: Array.from({ length: 65 }, () => frame) },
])("rejects a crash stack outside the scrubbed schema (fixture %#)", async (report) => {
  const { post, writes } = setup();
  const response = await post(request({ ...envelope, report }));

  expect(response.status).toBe(400);
  expect(await response.text()).not.toContain(IP);
  expect(writes).toHaveLength(0);
});

test.each(["ed25519", "mlDsa44"] as const)(
  "requires the crash stack's %s signature",
  async (key) => {
    const { post, writes } = setup();
    const signatures = { ...envelope.signatures, [key]: corrupt(envelope.signatures[key]) };

    expect((await post(request({ ...envelope, signatures }))).status).toBe(401);
    expect(writes).toHaveLength(0);
  }
);

test("invalid detached signatures do not reveal whether the Installation ID is registered", async () => {
  const pinned = setup();
  const absent = setup({ registered: false });

  const wrong = {
    ...envelope,
    signatures: { ...envelope.signatures, ed25519: corrupt(envelope.signatures.ed25519) },
  };

  const responses = await Promise.all([pinned.post(request(wrong)), absent.post(request(wrong))]);

  expect(responses.map(({ status }) => status)).toEqual([401, 401]);
  const [one, two] = await Promise.all(responses.map((response) => response.text()));

  expect(one).toBe(two);
  expect(one).toContain('"code":"bad_signature"');
});

test("a detached crash signature cannot be reused from a Telemetry Report or after changing frames", async () => {
  const { post, writes } = setup();

  expect((await post(request({ ...envelope, signatures: signed.signatures }))).status).toBe(401);
  expect(
    (await post(request({ ...envelope, report: { ...crash, frames: [{ ...frame, line: 201 }] } })))
      .status
  ).toBe(401);
  expect(writes).toHaveLength(0);
});

test.each([
  [{ registered: false }, 401],
  [{ released: false }, 422],
  [{ admit: false }, 429],
] as const)("rejects the crash before ingest (fixture %#)", async (options, status) => {
  const { post, writes } = setup(options);

  expect((await post(request(envelope))).status).toBe(status);
  expect(writes).toHaveLength(0);
});

test("checks the plausibility window on validly signed crash stacks", async () => {
  const { post, writes } = setup();
  const response = await post(request(await signCrash({ ...crash, hour: "2026-12-01T00:00:00Z" })));

  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ code: "implausible_crash" });
  expect(writes).toHaveLength(0);
});
