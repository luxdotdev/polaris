import {
  checkPlausible,
  PLAUSIBILITY_BOUNDS,
  SignedTelemetryEnvelope,
  TELEMETRY_MAX_REPORT_BYTES,
  verifyEnvelope,
  type TelemetryReport,
} from "@polaris/telemetry";
import type { Ingest } from "./axiom";
import { badSignature, decodeBody, guarded, rejected, type Admission } from "./http";
import { registrationFor } from "./identity";
import { sha256, ttlForHour, writeOnce } from "./ingest";
import type { TelemetryStore } from "./store";

interface Reports {
  admit: Admission;
  store: TelemetryStore;
  ingest: Ingest;
  released: (report: TelemetryReport) => Promise<boolean>;
  seedIds: ReadonlySet<string>;
  now?: () => number;
}

function reservationOf(
  report: TelemetryReport,
  registeredAt: number,
  receivedAt: number,
  seedAllowed: boolean
) {
  const { installationId, hour, processKind } = report;
  const age = seedAllowed ? PLAUSIBILITY_BOUNDS.maxSeedAgeMs : PLAUSIBILITY_BOUNDS.maxLiveAgeMs;

  return {
    dataset: "telemetry-reports",
    reportId: sha256(JSON.stringify([installationId, hour, processKind])),
    digest: sha256(JSON.stringify(report)),
    ttlSeconds: ttlForHour(hour, age, receivedAt),
    installationId,
    registeredAt,
    receivedAt,
    renewRegistration: report.origin === "live",
  } as const;
}

async function verifyReport(envelope: SignedTelemetryEnvelope, store: TelemetryStore) {
  if (!verifyEnvelope(envelope)) return badSignature();

  return registrationFor(store, envelope.identity);
}

export const reportsRoute = ({
  admit,
  store,
  ingest,
  released,
  seedIds,
  now = Date.now,
}: Reports) =>
  guarded(admit, "reports", async (request) => {
    const envelope = await decodeBody(request, TELEMETRY_MAX_REPORT_BYTES, SignedTelemetryEnvelope);

    if (envelope instanceof Response) return envelope;
    const pin = await verifyReport(envelope, store);

    if (pin instanceof Response) return pin;
    const { report } = envelope;

    const seedAllowed = seedIds.has(report.installationId);

    if (report.origin === "seed" && !seedAllowed) {
      return rejected(
        403,
        "seed_forbidden",
        "This Installation ID cannot send seed Reports.",
        "Use an allowlisted seed Installation ID."
      );
    }

    const time = now();

    if (!checkPlausible(report, { now: time }).ok) {
      return rejected(
        422,
        "implausible_report",
        "The Report is outside Product Telemetry limits.",
        "Check the Report hour and metric bounds."
      );
    }

    const reservation = reservationOf(report, pin.registeredAt, time, seedAllowed);

    // Client installs need activity days too, or their crashes never count as established Hosts.
    const activity =
      report.origin === "live"
        ? {
            registrationDay: pin.registrationDay,
            receivedDay: new Date(time).toISOString().slice(0, 10),
          }
        : {};

    return writeOnce({
      store,
      ingest,
      reservation,
      released: () => released(report),
      row: { ...report, ...activity, reportId: reservation.reportId },
    });
  });
