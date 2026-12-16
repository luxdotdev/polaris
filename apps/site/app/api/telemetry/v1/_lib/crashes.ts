import { crashSignatureFromFrames } from "@polaris/feedback";
import {
  PLAUSIBILITY_BOUNDS,
  SignedCrashReport,
  TELEMETRY_MAX_REPORT_BYTES,
  crashSigningBytes,
  type CrashReport,
} from "@polaris/telemetry";
import type { Ingest } from "./axiom";
import { decodeBody, guarded, rejected, type Admission } from "./http";
import { authenticateDetached } from "./identity";
import { sha256, ttlForHour, writeOnce } from "./ingest";
import type { TelemetryStore } from "./store";

interface Crashes {
  admit: Admission;
  store: TelemetryStore;
  ingest: Ingest;
  released: (report: Pick<CrashReport, "channel" | "appVersion">) => Promise<boolean>;
  now?: () => number;
}

export const crashesRoute = ({ admit, store, ingest, released, now = Date.now }: Crashes) =>
  guarded(admit, "crashes", async (request) => {
    const envelope = await decodeBody(request, TELEMETRY_MAX_REPORT_BYTES, SignedCrashReport);

    if (envelope instanceof Response) return envelope;
    const { identity, report, signatures } = envelope;
    const bytes = crashSigningBytes(report);
    const pin = await authenticateDetached(store, identity, bytes, signatures);

    if (pin instanceof Response) return pin;
    const time = now();
    const hour = Date.parse(report.hour);
    const maxAge = PLAUSIBILITY_BOUNDS.maxLiveAgeMs;

    if (hour > time + PLAUSIBILITY_BOUNDS.maxFutureSkewMs || hour < time - maxAge) {
      return rejected(
        422,
        "implausible_crash",
        "The crash Report hour is outside Product Telemetry limits.",
        "Check the crash Report hour."
      );
    }

    const { installationId } = identity;
    const digest = sha256(bytes);
    const reportId = sha256(`${installationId}:${digest}`);

    const reservation = {
      dataset: "telemetry-crashes",
      reportId,
      digest,
      installationId,
      registeredAt: pin.registeredAt,
      receivedAt: time,
      ttlSeconds: ttlForHour(report.hour, maxAge, time),
    } as const;

    const crashSignature = crashSignatureFromFrames(report.frames);

    const row =
      crashSignature === null
        ? { ...report, installationId, reportId }
        : { ...report, crashSignature, installationId, reportId };

    return writeOnce({
      store,
      ingest,
      reservation,
      released: () => released(report),
      row,
    });
  });
