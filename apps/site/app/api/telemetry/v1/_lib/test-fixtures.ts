import {
  generateInstallationIdentity,
  type InstallationPublicKeys,
  signEnvelope,
  toInstallationIdentityPublic,
  type HeartbeatTelemetryReport,
} from "@polaris/telemetry";
import { expect } from "bun:test";
import { Schema } from "effect";
import { pinDigest, type Dataset } from "./store";
import type { Ingest } from "./axiom";
import type { TelemetryStore } from "./store";

export const NOW = Date.parse("2026-12-09T12:24:00Z");

export const IP = "203.0.113.177";

export const identity = await generateInstallationIdentity();

export const registration = toInstallationIdentityPublic(identity);

export const report = {
  kind: "heartbeat",
  schemaVersion: 1,
  installationId: identity.installationId,
  processKind: "daemon",
  origin: "live",
  hour: "2026-12-09T10:00:00Z",
  appVersion: "1.2.3",
  channel: "stable",
  environment: { os: "linux", arch: "arm64", performanceClass: "low", harnesses: [] },
  idleWakeups: 1,
} satisfies HeartbeatTelemetryReport;

export const signReport = (change?: Partial<HeartbeatTelemetryReport>) =>
  signEnvelope({ ...report, ...change }, identity);

export const signed = await signReport();

export const corrupt = (value: string) => (value[0] === "A" ? "B" : "A") + value.slice(1);

export function request(body: Schema.Json, headers: HeadersInit = {}) {
  const all = new Headers(headers);

  if (!all.has("x-vercel-forwarded-for")) all.set("x-vercel-forwarded-for", IP);
  all.set("content-type", "application/json");

  return new Request("https://telemetry.test/api", {
    method: "POST",
    headers: all,
    body: JSON.stringify(body),
  });
}

export function fakeStore(now = () => NOW) {
  const keys = new Map<string, InstallationPublicKeys>();
  const registered = new Map<string, number>();
  const rows = new Map<string, { digest: string; committed: boolean }>();
  const days = new Map<string, string>();

  const store: TelemetryStore = {
    claimProfileDay: async ({ installationId, receivedAt, digest }) => {
      const key = `${Math.floor(receivedAt / 86_400_000)}/${installationId}`;
      const existing = days.get(key);

      if (existing !== undefined) return existing === digest ? "allowed" : "conflict";
      days.set(key, digest);

      return "allowed";
    },
    getRegistration: async (id) => {
      const publicKeys = keys.get(id);
      const registeredAt = registered.get(id) ?? NOW - 8 * 86_400_000;

      return publicKeys
        ? {
            keyDigest: pinDigest(publicKeys),
            registeredAt,
            registrationDay: new Date(registeredAt).toISOString().slice(0, 10),
          }
        : null;
    },
    register: async (id, value) => {
      if (keys.has(id)) return "existing";
      keys.set(id, value);
      registered.set(id, now());

      return "new";
    },
    replay: async ({ dataset, reportId, digest }) => {
      const existing = rows.get(`${dataset}/${reportId}`);

      if (existing?.digest !== digest) return null;

      return existing.committed ? "committed" : "pending";
    },
    reserve: async ({ dataset, reportId, digest }) => {
      const key = `${dataset}/${reportId}`;
      const existing = rows.get(key);

      if (existing) {
        if (existing.digest !== digest) return "conflict";

        return existing.committed ? "committed" : "pending";
      }

      rows.set(key, { digest, committed: false });

      return "new";
    },
    finish: async ({ dataset, reportId, digest }, confirmed) => {
      const key = `${dataset}/${reportId}`;

      if (confirmed) rows.set(key, { digest, committed: true });
      else rows.delete(key);
    },
  };

  return { store, keys };
}

const axiomRow = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json));

export function expectOnlyAxiomRow(
  writes: ReadonlyArray<Parameters<Ingest>>,
  dataset: Dataset,
  expected: Readonly<Record<string, Schema.Json>>
) {
  expect(writes).toHaveLength(1);
  const [write] = writes;

  if (!write) throw new Error("Expected one Axiom write");
  const [destination, row] = write;
  const { reportId, ...body } = axiomRow(row);

  expect(destination).toBe(dataset);
  expect(reportId).toMatch(/^[a-f0-9]{64}$/);
  expect(body).toEqual(expected);
  expect(JSON.stringify(writes)).not.toContain(IP);
}

export function fakeAxiom() {
  const writes: Array<Parameters<Ingest>> = [];

  const ingest: Ingest = async (...args) => {
    writes.push(args);

    return "confirmed";
  };

  return { ingest, writes };
}
