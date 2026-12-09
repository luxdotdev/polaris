import {
  PLAUSIBILITY_BOUNDS,
  SignedCrashReport,
  TELEMETRY_MAX_REPORT_BYTES,
  crashFrameFor,
  crashSigningBytes,
  type CrashReport,
} from "@polaris/telemetry";
import { Schema } from "effect";
import type { LoadCrashSources } from "./crash-sources";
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
  sources: LoadCrashSources;
  now?: () => number;
}

const validateSourceFrames = async (report: CrashReport, sources: LoadCrashSources) => {
  if (report.frames.every((frame) => frame.package === "external")) return null;
  const validFrame = Schema.is(crashFrameFor(await sources(report)));

  return report.frames.every((frame) => validFrame(frame))
    ? null
    : rejected(
        422,
        "unshipped_crash_frame",
        "A crash frame is not in this Release's Diagnostics source manifest.",
        "Send only shipped frames, with all other frames marked as external."
      );
};

export const crashesRoute = ({
  admit,
  store,
  ingest,
  released,
  sources,
  now = Date.now,
}: Crashes) =>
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

    return writeOnce({
      store,
      ingest,
      reservation,
      released: () => released(report),
      validateReleasePayload: () => validateSourceFrames(report, sources),
      row: { ...report, installationId, reportId },
    });
  });
