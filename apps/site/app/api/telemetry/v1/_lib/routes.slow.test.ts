import { expect, test } from "bun:test";
import { TELEMETRY_MAX_REPORT_BYTES, signEnvelope } from "@polaris/telemetry";
import { registerRoute } from "./identity";
import { reportsRoute } from "./reports";
import {
  corrupt,
  expectOnlyAxiomRow,
  fakeAxiom,
  fakeStore,
  identity,
  IP,
  NOW,
  registration,
  report,
  request,
  signed,
  signReport,
} from "./test-fixtures";

function setup(
  options: { seed?: boolean; allowed?: boolean; released?: boolean; now?: () => number } = {}
) {
  const now = options.now ?? (() => NOW);
  const { store, keys } = fakeStore(now);
  const { ingest, writes } = fakeAxiom();
  const admit = async () => options.allowed ?? true;

  const reports = {
    admit,
    store,
    ingest,
    released: async () => options.released ?? true,
    seedIds: new Set(options.seed ? [registration.installationId] : []),
    now,
  };

  return {
    register: registerRoute(admit, store, now),
    postReport: reportsRoute(reports),
    reports,
    keys,
    writes,
  };
}

test("registers once and acknowledges a replay without replacing the original keys", async () => {
  const { register, keys } = setup();

  expect((await register(request(registration))).status).toBe(204);
  expect((await register(request(registration))).status).toBe(204);

  const changed = {
    ...registration,
    publicKeys: { ...registration.publicKeys, ed25519: corrupt(registration.publicKeys.ed25519) },
  };

  expect(await (await register(request(changed))).json()).toMatchObject({
    code: "invalid_identity",
  });
  expect(keys.get(registration.installationId)).toEqual(registration.publicKeys);
});

test("an existing key pin does not accept another key pair even with a valid incoming registration", async () => {
  const { register, keys } = setup();
  const pinned = { ...registration.publicKeys, mlDsa44: corrupt(registration.publicKeys.mlDsa44) };

  keys.set(registration.installationId, pinned);
  expect((await register(request(registration))).status).toBe(409);
  expect(keys.get(registration.installationId)).toEqual(pinned);
});

test.each([
  [{ ...registration, installationId: "0".repeat(32) }, "invalid_identity"],
  [{ ...registration, pow: { nonce: 0, difficultyBits: 0 } }, "invalid_identity"],
  [{ ...registration, publicKeys: { ...registration.publicKeys, ed25519: "A" } }, "invalid_body"],
  [{ ...registration, pow: { ...registration.pow, ip: IP } }, "invalid_body"],
] as const)("rejects invalid registration and writes no keys (fixture %#)", async (body, code) => {
  const { register, keys } = setup();
  const response = await register(request(body));

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code });
  expect(keys.size).toBe(0);
});

test("reports for an unregistered Installation ID fail before Axiom", async () => {
  const { postReport, writes } = setup();
  const response = await postReport(request(signed));

  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({ code: "not_registered" });
  expect(writes).toHaveLength(0);
});

test("a Report with invalid proof or signatures never looks up its Installation ID", async () => {
  const { reports, writes } = setup();

  const post = reportsRoute({
    ...reports,
    store: {
      ...reports.store,
      getRegistration: async () => {
        throw new Error("must authenticate first");
      },
    },
  });

  const failedProof = {
    ...signed,
    identity: { ...registration, pow: { nonce: 0, difficultyBits: 0 } },
  };

  const failedSignature = {
    ...signed,
    signatures: { ...signed.signatures, ed25519: corrupt(signed.signatures.ed25519) },
  };

  for (const body of [failedProof, failedSignature]) {
    const response = await post(request(body));

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "bad_signature" });
  }

  expect(writes).toHaveLength(0);
});

test("the route checks the stored keys even if the envelope verifies on its own", async () => {
  const { keys, postReport, writes } = setup();

  keys.set(registration.installationId, {
    ...registration.publicKeys,
    ed25519: corrupt(registration.publicKeys.ed25519),
  });
  expect((await postReport(request(signed))).status).toBe(401);
  expect(writes).toHaveLength(0);
});

test.each(["ed25519", "mlDsa44"] as const)(
  "rejects a bad %s signature when only that signature is changed",
  async (key) => {
    const { register, postReport, writes } = setup();

    await register(request(registration));
    const signatures = { ...signed.signatures, [key]: corrupt(signed.signatures[key]) };
    const response = await postReport(request({ ...signed, signatures }));

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "bad_signature" });
    expect(writes).toHaveLength(0);
  }
);

test.each([
  { ...signed, report: { ...report, installationId: "0".repeat(32) } },
  { ...signed, identity: { ...registration, pow: { nonce: 0, difficultyBits: 0 } } },
])("rejects a mismatched Report identity or invalid proof (fixture %#)", async (body) => {
  const { register, postReport, writes } = setup();

  await register(request(registration));
  expect((await postReport(request(body))).status).toBe(401);
  expect(writes).toHaveLength(0);
});

test.each([undefined, "1", String(TELEMETRY_MAX_REPORT_BYTES + 1)])(
  "rejects oversized bodies regardless of Content-Length (%s)",
  async (length) => {
    const { postReport, writes } = setup();
    const headers = length === undefined ? {} : { "content-length": length };

    const response = await postReport(
      request({ padding: "é".repeat(TELEMETRY_MAX_REPORT_BYTES / 2) }, headers)
    );

    expect(response.status).toBe(413);
    expect(writes).toHaveLength(0);
  }
);

test("nested extra fields, malformed JSON, a missing body and invalid UTF-8 are rejected without echoing input", async () => {
  const { postReport, writes } = setup();
  const bodies = [null, `{${IP}`, new Uint8Array([0xc3, 0x28])];

  const requests = [
    request({
      ...signed,
      report: { ...signed.report, environment: { ...report.environment, hostname: IP } },
    }),
    ...bodies.map((body) => new Request("https://telemetry.test/api", { method: "POST", body })),
  ];

  for (const incoming of requests) {
    const response = await postReport(incoming);

    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(IP);
  }

  expect(writes).toHaveLength(0);
});

test.each([
  [{ idleWakeups: 999_999 }, {}, 422, "implausible_report"],
  [{ appVersion: "9.9.9" }, { released: false }, 422, "unreleased_version"],
  [{ origin: "seed" }, {}, 403, "seed_forbidden"],
  [{}, { allowed: false }, 429, "rate_limited"],
] as const)("rejects the Report before Axiom (%#)", async (change, options, status, code) => {
  const { postReport, keys, writes } = setup(options);

  keys.set(registration.installationId, registration.publicKeys);
  const response = await postReport(request(await signReport(change)));

  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ code });
  expect(writes).toHaveLength(0);
});

test("backdated live Reports carry day-only registration and receipt evidence from the server", async () => {
  let clock = Date.parse("2026-12-06T23:59:50Z");
  const { register, postReport, writes } = setup({ now: () => clock });

  expect((await register(request(registration))).status).toBe(204);
  clock = NOW;
  expect((await register(request(registration))).status).toBe(204);
  const backdated = await signReport({ hour: "2026-12-05T11:00:00Z" });

  expect((await postReport(request(backdated))).status).toBe(204);
  expectOnlyAxiomRow(writes, "telemetry-reports", {
    ...backdated.report,
    registrationDay: "2026-12-06",
    receivedDay: "2026-12-09",
  });
});

test("live Desktop App Reports carry registration and receipt days, as Daemon Reports do", async () => {
  let clock = Date.parse("2026-12-06T23:59:50Z");
  const { register, postReport, writes } = setup({ now: () => clock });

  expect((await register(request(registration))).status).toBe(204);
  clock = NOW;

  const client = await signEnvelope(
    {
      ...report,
      kind: "hourly",
      processKind: "client",
      histograms: {},
      usage: [],
      features: [],
      errors: [],
      onboarding: [],
    },
    identity
  );

  expect((await postReport(request(client))).status).toBe(204);
  expectOnlyAxiomRow(writes, "telemetry-reports", {
    ...client.report,
    registrationDay: "2026-12-06",
    receivedDay: "2026-12-09",
  });
});

test("allowlisted seed Reports carry only schema fields and a server-generated Report ID to Axiom", async () => {
  const { register, postReport, writes } = setup({ seed: true });

  await register(request(registration));
  const seed = await signReport({ origin: "seed" });

  expect((await postReport(request(seed))).status).toBe(204);
  expectOnlyAxiomRow(writes, "telemetry-reports", seed.report);
});

test("shared reservation admits one same-hour Report, rejects changes, and permits a different process or hour", async () => {
  const { keys, postReport, reports, writes } = setup();

  keys.set(registration.installationId, registration.publicKeys);
  const anotherInstance = reportsRoute(reports);
  const pair = await Promise.all([postReport(request(signed)), anotherInstance(request(signed))]);

  expect(pair.map(({ status }) => status)).toContain(204);
  expect((await anotherInstance(request(signed))).status).toBe(204);
  const { idleWakeups = report.idleWakeups, ...rest } = signed.report;

  expect((await postReport(request({ ...signed, report: { idleWakeups, ...rest } }))).status).toBe(
    204
  );
  expect((await postReport(request(await signReport({ idleWakeups: 2 })))).status).toBe(409);
  expect(
    (await postReport(request(await signReport({ hour: "2026-12-09T11:00:00Z" })))).status
  ).toBe(204);

  const client = await signEnvelope(
    {
      ...report,
      kind: "hourly",
      processKind: "client",
      histograms: {},
      usage: [],
      features: [],
      errors: [],
      onboarding: [],
    },
    identity
  );

  expect((await postReport(request(client))).status).toBe(204);
  expect(writes).toHaveLength(3);
});

test("a confirmed replay needs no release lookup and leaves the original activity dates unchanged", async () => {
  let time = NOW - 86_400_000;
  const { register, postReport, reports, writes } = setup({ now: () => time });

  expect((await register(request(registration))).status).toBe(204);
  time = NOW;
  expect((await postReport(request(signed))).status).toBe(204);

  const handler = reportsRoute({
    ...reports,
    released: async () => {
      throw new Error("GitHub unavailable");
    },
  });

  time += 86_400_000;
  expect((await handler(request(signed))).status).toBe(204);
  expectOnlyAxiomRow(writes, "telemetry-reports", {
    ...signed.report,
    registrationDay: "2026-12-08",
    receivedDay: "2026-12-09",
  });
});

test.each(["ingest", "reserve"] as const)(
  "a lost %s response keeps the exact row pending but another hour can write",
  async (lost) => {
    const { keys, reports, writes } = setup();
    const original = reports.store;
    let calls = 0;

    keys.set(registration.installationId, registration.publicKeys);

    const handler = reportsRoute({
      ...reports,
      store: {
        ...original,
        reserve: async (reservation) => {
          const state = await original.reserve(reservation);

          if (lost === "reserve" && calls++ === 0) throw new Error("Redis response lost");

          return state;
        },
      },
      ingest: async (...args) => {
        if (lost === "ingest" && calls++ === 0) return "unknown";

        return reports.ingest(...args);
      },
    });

    expect((await handler(request(signed))).status).toBe(503);
    expect((await handler(request(signed))).status).toBe(503);
    expect(writes).toHaveLength(0);
    const otherHour = await signReport({ hour: "2026-12-09T11:00:00Z" });

    expect((await handler(request(otherHour))).status).toBe(204);
    expectOnlyAxiomRow(writes, "telemetry-reports", {
      ...otherHour.report,
      registrationDay: "2026-12-01",
      receivedDay: "2026-12-09",
    });
  }
);

test.each(["refused", "unknown"] as const)(
  "handles %s writes without falsely acknowledging a Report",
  async (failure) => {
    const { keys, reports, writes } = setup();

    keys.set(registration.installationId, registration.publicKeys);
    let next = false;

    const handler = reportsRoute({
      ...reports,
      ingest: async (...args) => {
        if (next) return reports.ingest(...args);
        next = true;

        return failure;
      },
    });

    expect((await handler(request(signed))).status).toBe(503);
    expect((await handler(request(signed))).status).toBe(failure === "refused" ? 204 : 503);
    expect(writes).toHaveLength(failure === "refused" ? 1 : 0);
  }
);
