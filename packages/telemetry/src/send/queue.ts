import { rmSync } from "node:fs";
import { Option, Schema } from "effect";
import {
  TELEMETRY_MAX_REPORT_BYTES,
  TELEMETRY_QUEUE_MAX_AGE_MS,
  TELEMETRY_QUEUE_MAX_BYTES,
} from "../constants.ts";
import { HeartbeatTelemetryReport, HourlyTelemetryReport, UtcHour } from "../schema.ts";
import { readPrivateFile, replacePrivateFile } from "./files.ts";
import { Registration } from "./registration.ts";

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

const decodeQueuedReport = Schema.decodeUnknownOption(QueuedReport, { onExcessProperty: "error" });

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

  const clear = () => {
    saved = undefined;
    rmSync(path, { force: true });
    saved = empty;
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
      const state = load();
      const decoded = decodeQueuedReport(input);

      // Retrying can't fix a Report outside the schema; only a failed write throws.
      if (Option.isNone(decoded)) return false;
      const report = decoded.value;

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
    /** Rewrite every saved Report through `keep`; a file that can't be read is deleted. */
    restrict: (keep: (report: QueuedReport) => QueuedReport | undefined, now: number) => {
      const readable = () => {
        try {
          return load();
        } catch {
          return empty;
        }
      };

      const state = readable();

      if (state === empty) return clear();
      const last = state.last === null ? undefined : keep(state.last.report);

      const next = {
        ...state,
        reports: state.reports.flatMap((report) => keep(report) ?? []),
        last: state.last === null || last === undefined ? null : { ...state.last, report: last },
      };

      if (JSON.stringify(next) !== JSON.stringify(state)) persist(fit(next, now));
    },
    clear,
  };
};
