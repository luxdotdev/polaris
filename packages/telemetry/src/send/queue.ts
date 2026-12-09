import { rmSync } from "node:fs";
import { Schema } from "effect";
import {
  TELEMETRY_MAX_REPORT_BYTES,
  TELEMETRY_QUEUE_MAX_AGE_MS,
  TELEMETRY_QUEUE_MAX_BYTES,
} from "../constants.ts";
import { RegistrationDifficulty } from "../identity/difficulty.ts";
import { InstallationId, InstallationProofOfWork } from "../identity/wire.ts";
import { HeartbeatTelemetryReport, HourlyTelemetryReport, UtcHour } from "../schema.ts";
import { readPrivateFile, replacePrivateFile } from "./files.ts";

const { installationId: hourlyId, ...hourlyFields } = HourlyTelemetryReport.fields;

const { installationId: heartbeatId, ...heartbeatFields } = HeartbeatTelemetryReport.fields;

const QueuedHourlyReport = Schema.Struct({
  ...hourlyFields,
  installationId: Schema.optionalKey(hourlyId),
});

const QueuedHeartbeatReport = Schema.Struct({
  ...heartbeatFields,
  installationId: Schema.optionalKey(heartbeatId),
});

export const QueuedReport = Schema.Union([QueuedHourlyReport, QueuedHeartbeatReport]);

export type QueuedReport = typeof QueuedReport.Type;

const decodeQueuedReport = Schema.decodeUnknownSync(QueuedReport, { onExcessProperty: "error" });

const Registration = Schema.Struct({
  installationId: InstallationId,
  pow: Schema.optionalKey(
    Schema.Struct({
      ...InstallationProofOfWork.fields,
      difficultyBits: RegistrationDifficulty,
    })
  ),
  retryAt: Schema.optionalKey(Schema.Int),
});

type Registration = typeof Registration.Type;

const QueueState = Schema.Struct({
  registration: Schema.optionalKey(Registration),
  reports: Schema.Array(QueuedReport),
  last: Schema.NullOr(
    Schema.Struct({ report: QueuedReport, sentAt: Schema.NullOr(Schema.String) })
  ),
  lastSentHour: Schema.NullOr(UtcHour),
  lastProducedHour: Schema.NullOr(UtcHour),
});

type QueueState = typeof QueueState.Type;

const decodeState = Schema.decodeUnknownSync(Schema.fromJsonString(QueueState), {
  onExcessProperty: "error",
});

const empty: QueueState = { reports: [], last: null, lastSentHour: null, lastProducedHour: null };

const expired = (report: QueuedReport, now: number) =>
  Date.parse(report.hour) <= now - TELEMETRY_QUEUE_MAX_AGE_MS;

const keyOf = (report: QueuedReport) => `${report.origin}/${report.hour}`;

export { keyOf as queuedReportKey };

const newer = (a: typeof UtcHour.Type, b: typeof UtcHour.Type | null) =>
  b === null || a > b ? a : b;

const fit = (state: QueueState, now: number) => {
  const last = state.last !== null && !expired(state.last.report, now) ? state.last : null;
  const header = { ...state, last, reports: [] };

  const reports = state.reports
    .filter((report) => !expired(report, now))
    .toSorted((left, right) => left.hour.localeCompare(right.hour));

  let bytes = Buffer.byteLength(JSON.stringify(header));
  let first = reports.length;

  while (first > 0) {
    const weight =
      Buffer.byteLength(JSON.stringify(reports[first - 1])) + Number(first < reports.length);

    if (bytes + weight > TELEMETRY_QUEUE_MAX_BYTES) break;
    bytes += weight;
    first--;
  }

  return { ...header, reports: reports.slice(first) };
};

/** The private on-disk queue: 7 days and 1 MiB at most, oldest dropped first (ADR 0142). */
export const reportQueue = (path: string) => {
  let saved: QueueState | undefined;

  const load = () => {
    if (saved !== undefined) return saved;
    const raw = readPrivateFile(path, TELEMETRY_QUEUE_MAX_BYTES);
    saved = raw === undefined ? empty : decodeState(raw);

    return saved;
  };

  const persist = (state: QueueState) => {
    replacePrivateFile(path, JSON.stringify(state));
    saved = state;

    return state;
  };

  const read = (now: number) => {
    const state = load();
    const next = fit(state, now);

    return next.reports.length === state.reports.length && next.last === state.last
      ? state
      : persist(next);
  };

  return {
    read,
    saveRegistration: (registration: Registration, now: number) => {
      persist(fit({ ...load(), registration }, now));
    },
    enqueue: (input: QueuedReport, now: number) => {
      const report = decodeQueuedReport(input);
      const state = load();

      if (
        expired(report, now) ||
        Buffer.byteLength(JSON.stringify(report)) > TELEMETRY_MAX_REPORT_BYTES
      )
        return false;

      if (state.reports.some((queued) => keyOf(queued) === keyOf(report))) return false;

      const last =
        state.last === null || report.hour >= state.last.report.hour
          ? { report, sentAt: null }
          : state.last;

      persist(
        fit(
          {
            ...state,
            reports: [...state.reports, report],
            last,
            lastProducedHour: newer(report.hour, state.lastProducedHour),
          },
          now
        )
      );

      return true;
    },
    settle: (report: QueuedReport, sentAt: string | null, now: number) => {
      const state = load();
      const wasLast = state.last !== null && keyOf(state.last.report) === keyOf(report);
      const last = wasLast && sentAt !== null ? { report, sentAt } : state.last;
      persist(
        fit(
          {
            ...state,
            reports: state.reports.filter((queued) => keyOf(queued) !== keyOf(report)),
            last,
            lastSentHour:
              sentAt === null ? state.lastSentHour : newer(report.hour, state.lastSentHour),
          },
          now
        )
      );
    },
    clear: () => {
      saved = undefined;
      rmSync(path, { force: true });
      saved = empty;
    },
  };
};
