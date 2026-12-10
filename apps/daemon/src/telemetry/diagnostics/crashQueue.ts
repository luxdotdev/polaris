/**
 * Persisted private queue for scrubbed Crash Reports (ADR 0142, ENG-1386).
 * Bounded by 7-day age and 1 MiB on disk (oldest dropped first), mode 0600.
 */
import { rmSync } from "node:fs";
import { CrashReport, crashSigningBytes } from "@polaris/telemetry/crash";
import {
  TELEMETRY_MAX_REPORT_BYTES,
  TELEMETRY_QUEUE_MAX_AGE_MS,
  TELEMETRY_QUEUE_MAX_BYTES,
} from "@polaris/telemetry/report";
import { Schema } from "effect";
import { readPrivateFile, replacePrivateFile } from "@polaris/telemetry/send/files";

const CrashQueueState = Schema.Struct({
  crashes: Schema.Array(CrashReport),
});

type CrashQueueState = typeof CrashQueueState.Type;

const decodeCrash = Schema.decodeUnknownSync(CrashReport, { onExcessProperty: "error" });

const decodeState = Schema.decodeUnknownSync(Schema.fromJsonString(CrashQueueState), {
  onExcessProperty: "error",
});

const EMPTY: CrashQueueState = { crashes: [] };

const decoder = new TextDecoder();

const crashKey = (report: CrashReport): string => decoder.decode(crashSigningBytes(report));

const expired = (report: CrashReport, now: number): boolean =>
  Date.parse(report.hour) <= now - TELEMETRY_QUEUE_MAX_AGE_MS;

const fit = (state: CrashQueueState, now: number, maxBytes: number): CrashQueueState => {
  const valid = state.crashes
    .filter((crash) => !expired(crash, now))
    .toSorted((left, right) => left.hour.localeCompare(right.hour));

  let bytes = Buffer.byteLength(JSON.stringify(EMPTY));
  let first = valid.length;

  while (first > 0) {
    const weight =
      Buffer.byteLength(JSON.stringify(valid[first - 1])) + Number(first < valid.length);

    if (bytes + weight > maxBytes) break;
    bytes += weight;
    first -= 1;
  }

  return { crashes: valid.slice(first) };
};

export interface CrashQueue {
  readonly read: (now: number) => ReadonlyArray<CrashReport>;
  readonly enqueue: (report: CrashReport, now: number) => boolean;
  readonly settle: (report: CrashReport, now: number) => void;
  readonly clear: () => void;
}

/** Private, atomically replaced disk queue for pending Crash Reports. */
export const crashQueue = (path: string, maxBytes = TELEMETRY_QUEUE_MAX_BYTES): CrashQueue => {
  let saved: CrashQueueState | undefined;

  const load = (): CrashQueueState => {
    if (saved !== undefined) return saved;
    const raw = readPrivateFile(path, maxBytes);

    if (raw === undefined) {
      saved = EMPTY;

      return saved;
    }

    try {
      saved = decodeState(raw);
    } catch {
      saved = EMPTY;
    }

    return saved;
  };

  const persist = (state: CrashQueueState): CrashQueueState => {
    replacePrivateFile(path, JSON.stringify(state));
    saved = state;

    return state;
  };

  const read = (now: number): ReadonlyArray<CrashReport> => {
    const state = load();
    const next = fit(state, now, maxBytes);

    return (next.crashes.length === state.crashes.length ? state : persist(next)).crashes;
  };

  return {
    read,
    enqueue: (input, now) => {
      const report = decodeCrash(input);

      if (
        expired(report, now) ||
        Buffer.byteLength(JSON.stringify(report)) > TELEMETRY_MAX_REPORT_BYTES
      ) {
        return false;
      }

      const state = load();
      const key = crashKey(report);

      if (state.crashes.some((queued) => crashKey(queued) === key)) return false;

      persist(fit({ crashes: [...state.crashes, report] }, now, maxBytes));

      return true;
    },
    settle: (report, now) => {
      const state = load();
      const key = crashKey(report);

      persist(
        fit({ crashes: state.crashes.filter((queued) => crashKey(queued) !== key) }, now, maxBytes)
      );
    },
    clear: () => {
      saved = undefined;
      rmSync(path, { force: true });
      saved = EMPTY;
    },
  };
};
