import { expect, test } from "bun:test";
import {
  EXTERNAL_CRASH_FRAME,
  type CrashReport,
  crashSourceMembership,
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

function setup({
  registered = true,
  released = true,
  admit = true,
  sources = ["apps/daemon/src/engine/session.ts"],
} = {}) {
  const { store, keys } = fakeStore();
  const { ingest, writes } = fakeAxiom();

  if (registered) keys.set(identity.installationId, identity.publicKeys);

  return {
    post: crashesRoute({
      store,
      ingest,
      admit: async () => admit,
      released: async () => released,
      sources: async () => crashSourceMembership(sources),
      now: () => NOW,
    }),
    writes,
  };
}

test("an authenticated crash stack goes exclusively to the crash dataset, without the IP or envelope", async () => {
  const { post, writes } = setup();

  expect((await post(request(envelope))).status).toBe(204);
  expect((await post(request(envelope))).status).toBe(204);
  expectOnlyAxiomRow(writes, "telemetry-crashes", {
    ...crash,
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
  { ...crash, frames: [{ ...frame, file: "s".repeat(201) }] },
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

test("a signed named crash must be in the Release manifest, while opaque frames need no manifest", async () => {
  const { post, writes } = setup({ sources: ["apps/daemon/src/engine/another.ts"] });
  const named = await post(request(envelope));

  expect(named.status).toBe(422);
  expect(await named.json()).toMatchObject({ code: "unshipped_crash_frame" });
  expect(writes).toHaveLength(0);

  const opaqueOnly = setup({ sources: [] });
  const report = { ...crash, frames: [EXTERNAL_CRASH_FRAME] };

  expect((await opaqueOnly.post(request(await signCrash(report)))).status).toBe(204);
  expectOnlyAxiomRow(opaqueOnly.writes, "telemetry-crashes", {
    ...report,
    installationId: identity.installationId,
  });
});
