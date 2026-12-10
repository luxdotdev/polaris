import { describe, expect, test } from "bun:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { Base64Url } from "effect/encoding";
import type { TelemetryReport } from "../schema.ts";
import {
  InstallationId,
  type InstallationKeyPair,
  installationIdOf,
  sign,
  signEnvelope,
  toInstallationIdentityPublic,
  verifyEnvelope,
  verifyIdentity,
} from "./index.ts";

const ed = ed25519.keygen(new Uint8Array(32).fill(1));

const pq = ml_dsa44.keygen(new Uint8Array(32).fill(2));

const identity: InstallationKeyPair = {
  installationId: InstallationId.make("191fde5f4722ef0743d1b6afc9feed70"),
  publicKeys: { ed25519: Base64Url.encode(ed.publicKey), mlDsa44: Base64Url.encode(pq.publicKey) },
  secretKeys: { ed25519: ed.secretKey, mlDsa44: pq.secretKey },
  // OpenSSL vector: SHA3-256 over the two raw keys and uint64-BE nonce starts 000027.
  pow: { nonce: 303875, difficultyBits: 17 },
};

const report = {
  kind: "heartbeat",
  schemaVersion: 1,
  installationId: identity.installationId,
  processKind: "daemon",
  origin: "live",
  hour: "2026-12-09T10:00:00Z",
  appVersion: "1.0.0",
  channel: "stable",
  environment: { os: "linux", arch: "arm64", performanceClass: "low", harnesses: [] },
  idleWakeups: 1,
} satisfies TelemetryReport;

const canonicalHeartbeat = (heartbeat: typeof report): string =>
  JSON.stringify({
    appVersion: heartbeat.appVersion,
    channel: heartbeat.channel,
    environment: { arch: "arm64", harnesses: [], os: "linux", performanceClass: "low" },
    hour: heartbeat.hour,
    idleWakeups: heartbeat.idleWakeups,
    installationId: heartbeat.installationId,
    kind: heartbeat.kind,
    origin: heartbeat.origin,
    processKind: heartbeat.processKind,
    schemaVersion: heartbeat.schemaVersion,
  });

const signed = await signEnvelope(report, identity);

const corrupt = (encoded: string): string => (encoded[0] === "A" ? "B" : "A") + encoded.slice(1);

describe("Installation ID registration", () => {
  test("derives a self-certifying ID and accepts a fixed SHA3-256 proof vector", () => {
    const registration = toInstallationIdentityPublic(identity);

    expect(installationIdOf(registration.publicKeys)).toBe(identity.installationId);
    expect(verifyIdentity(registration)).toBe(true);
    expect(verifyIdentity({ ...registration, installationId: "0".repeat(32) })).toBe(false);
    expect(verifyIdentity(identity)).toBe(false);
  });

  test("binds the stronger proof to its target without changing the v1 report proof", () => {
    const registration = toInstallationIdentityPublic(identity);
    // OpenSSL vector in the 19-bit domain starts 000001 (23 leading zero bits).
    const adaptive = { ...registration, pow: { nonce: 845470, difficultyBits: 19 } };
    const options = { registration: true };

    expect(verifyIdentity(adaptive, options)).toBe(true);
    expect(
      verifyIdentity({ ...adaptive, pow: { ...adaptive.pow, difficultyBits: 21 } }, options)
    ).toBe(false);
    expect(verifyIdentity(adaptive)).toBe(false);
    expect(verifyEnvelope(signed)).toBe(true);
  });

  test("rejects a valid 16-bit proof even when the sender claims 17 bits", () => {
    // OpenSSL vector starts 0000a0: one bit short of the v1 target.
    const pow = { nonce: 29190, difficultyBits: 17 };

    expect(verifyEnvelope({ ...signed, identity: { ...signed.identity, pow } })).toBe(false);
    expect(verifyIdentity({ ...signed.identity, pow: { ...pow, difficultyBits: 16 } })).toBe(false);
  });
});

describe("hybrid signed Telemetry Report", () => {
  test("round-trips JSON without serializing secret keys; property order is not signed", () => {
    const serialized = JSON.stringify(signed);
    const { idleWakeups, ...rest } = report;

    const reordered = {
      idleWakeups,
      ...rest,
      environment: { harnesses: [], performanceClass: "low", arch: "arm64", os: "linux" },
    };

    expect(serialized).not.toContain("secretKeys");
    expect(verifyEnvelope(JSON.parse(serialized))).toBe(true);
    expect(verifyEnvelope({ ...signed, report: reordered })).toBe(true);
  });

  test.each(["ed25519", "mlDsa44"] as const)(
    "rejects if only the %s signature fails",
    (algorithm) => {
      const signatures = {
        ...signed.signatures,
        [algorithm]: corrupt(signed.signatures[algorithm]),
      };

      expect(verifyEnvelope({ ...signed, signatures })).toBe(false);
    }
  );

  test("rejects a tampered Report and undeclared properties", () => {
    expect(verifyEnvelope({ ...signed, report: { ...report, idleWakeups: 2 } })).toBe(false);
    expect(verifyEnvelope({ ...signed, report: { ...report, extra: true } })).toBe(false);
  });

  test("rejects signing a Report for another Installation ID", async () => {
    const other = { ...report, installationId: InstallationId.make("0".repeat(32)) };

    await Promise.resolve(
      expect(signEnvelope(other, identity)).rejects.toThrow("does not match signing keys")
    );
  });

  test("rejects a Report claiming another Installation ID even with both valid signatures", async () => {
    const other = { ...report, installationId: InstallationId.make("0".repeat(32)) };
    const signatures = await sign(new TextEncoder().encode(canonicalHeartbeat(other)), identity);

    expect(verifyEnvelope({ ...signed, report: other, signatures })).toBe(false);
  });

  test("accepts the v1 signing message but not the same bytes signed in another context", () => {
    const canonical = canonicalHeartbeat(report);

    const detached = (context: string) => {
      const bytes = new TextEncoder().encode(`${context}\0${identity.installationId}${canonical}`);

      return {
        ed25519: Base64Url.encode(ed25519.sign(bytes, ed.secretKey)),
        mlDsa44: Base64Url.encode(ml_dsa44.sign(bytes, pq.secretKey)),
      };
    };

    expect(verifyEnvelope({ ...signed, signatures: detached("polaris.telemetry.report.v1") })).toBe(
      true
    );
    expect(verifyEnvelope({ ...signed, signatures: detached("polaris.telemetry.report.v2") })).toBe(
      false
    );
  });
});
