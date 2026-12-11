/**
 * Local idempotency ledger for `polaris telemetry seed` (ADR 0142, ENG-1393).
 * Records accepted `(installationId, hour)` pairs in a private 0600 JSON file so reruns
 * skip already-seeded hours without touching the live Daemon's `reports.json` queue.
 */
import { TelemetryInstallationId } from "@polaris/protocol";
import { UtcHour } from "@polaris/telemetry/report";
import { readPrivateFile, replacePrivateFile } from "@polaris/telemetry/send/files";
import { Schema } from "effect";

const LEDGER_MAX_BYTES = 2 * 1024 * 1024;

const SeedLedgerSchema = Schema.Struct({
  version: Schema.Literal(1),
  sent: Schema.Record(TelemetryInstallationId, Schema.Array(UtcHour)),
});

type SeedLedgerData = typeof SeedLedgerSchema.Type;

const SeedLedgerJson = Schema.fromJsonString(SeedLedgerSchema);

const decodeLedger = Schema.decodeUnknownSync(SeedLedgerJson, { onExcessProperty: "error" });

const encodeLedger = Schema.encodeSync(SeedLedgerJson);

const emptyLedger = (): SeedLedgerData => ({ version: 1, sent: {} });

export interface SeedLedger {
  readonly hoursFor: (installationId: TelemetryInstallationId) => ReadonlySet<UtcHour>;
  readonly has: (installationId: TelemetryInstallationId, hour: UtcHour) => boolean;
  readonly record: (installationId: TelemetryInstallationId, hour: UtcHour) => void;
}

/** Opens a private `(installationId, hour)` seed ledger; never creates files on read. */
export const seedLedger = (path: string): SeedLedger => {
  let cached: SeedLedgerData | undefined;

  const load = (): SeedLedgerData => {
    if (cached !== undefined) return cached;
    const raw = readPrivateFile(path, LEDGER_MAX_BYTES);
    cached = raw === undefined ? emptyLedger() : decodeLedger(raw);

    return cached;
  };

  const hoursFor = (installationId: TelemetryInstallationId): ReadonlySet<UtcHour> =>
    new Set(load().sent[installationId] ?? []);

  const has = (installationId: TelemetryInstallationId, hour: UtcHour): boolean =>
    hoursFor(installationId).has(hour);

  const record = (installationId: TelemetryInstallationId, hour: UtcHour): void => {
    const state = load();
    const existing = state.sent[installationId] ?? [];

    if (existing.includes(hour)) return;
    const nextHours = [...existing, hour].toSorted();

    const next: SeedLedgerData = {
      version: 1,
      sent: { ...state.sent, [installationId]: nextHours },
    };

    replacePrivateFile(path, encodeLedger(next));
    cached = next;
  };

  return { hoursFor, has, record };
};
