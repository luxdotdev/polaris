import {
  checkPlausible,
  PLAUSIBILITY_BOUNDS,
  SignedTelemetryEnvelope,
  TELEMETRY_MAX_REPORT_BYTES,
  verifyEnvelope,
  type TelemetryReport,
} from "@polaris/telemetry";
import type { Ingest } from "./axiom";
import { badSignature, decodeBody, guarded, notRegistered, rejected, type Admission } from "./http";
import { sameKeys } from "./identity";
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

function reservationOf(report: TelemetryReport, now: number) {
  const { installationId, hour, processKind } = report;
  const age = PLAUSIBILITY_BOUNDS.maxSeedAgeMs;

  return {
    dataset: "telemetry-reports",
    reportId: sha256(JSON.stringify([installationId, hour, processKind])),
    digest: sha256(JSON.stringify(report)),
    ttlSeconds: ttlForHour(hour, age, now),
  } as const;
}

async function verifyReport(envelope: SignedTelemetryEnvelope, store: TelemetryStore) {
  const { identity, report } = envelope;

  if (report.installationId !== identity.installationId) return badSignature();
  const pinned = await store.getRegistration(identity.installationId);

  if (!pinned) return notRegistered();

  if (!sameKeys(identity.publicKeys, pinned.publicKeys)) return badSignature();

  if (!verifyEnvelope({ ...envelope, identity: { ...identity, publicKeys: pinned.publicKeys } }))
    return badSignature();

  return pinned;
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

    if (!(await released(report))) {
      return rejected(
        422,
        "unreleased_version",
        "The version and channel are not in the release feed.",
        "Send Reports only from a published Release."
      );
    }

    const reservation = reservationOf(report, time);

    const activity =
      report.processKind === "daemon" && report.origin === "live" && pin.registrationDay !== null
        ? {
            registrationDay: pin.registrationDay,
            receivedDay: new Date(time).toISOString().slice(0, 10),
          }
        : {};

    return writeOnce({
      store,
      ingest,
      reservation,
      row: { ...report, ...activity, reportId: reservation.reportId },
    });
  });
