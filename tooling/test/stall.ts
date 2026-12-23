/**
 * What a watchdog run has shown so far, and the reports built from it: which file a stalled
 * or killed run was in (`watchdog.ts`).
 */
import { PROGRESS_MARKER } from "./marker.ts";

/** What the run has shown so far, read from bun's per-file reporter and the progress markers. */
export interface Progress {
  /** The file bun's last header named. */
  readonly current: string | null;
  /** Each file's last result. */
  readonly lastTest: ReadonlyMap<string, string>;
  /** Files started and not ended, from the markers. */
  readonly running: ReadonlySet<string>;
  /** The files that ended last, the latest last. */
  readonly ended: ReadonlyArray<string>;
  readonly started: boolean;
}

export const initialProgress: Progress = {
  current: null,
  lastTest: new Map(),
  running: new Set(),
  ended: [],
  started: false,
};

/** Under GitHub Actions bun wraps each file header in a `::group::` log group. */
export const FILE_HEADER = /^(?:::group::)?(\S.*\.(?:test|spec)\.[cm]?[jt]sx?):$/;

const TEST_LINE = /^\((?:pass|fail|skip|todo)\) /;

const MARKER_LINE = /^(start|end) (.+)$/;

/** A stall between files names the last few that ended: one of them left its worker busy. */
const ENDED_KEPT = 4;

const observeMarker = (progress: Progress, marker: string): Progress => {
  const [, kind, file] = MARKER_LINE.exec(marker) ?? [];

  if (!file) return progress;
  const running = new Set(progress.running);

  if (kind === "start") return { ...progress, running: running.add(file), started: true };
  running.delete(file);

  return { ...progress, running, ended: [...progress.ended, file].slice(-ENDED_KEPT) };
};

export const observe = (progress: Progress, line: string): Progress => {
  if (line.startsWith(PROGRESS_MARKER))
    return observeMarker(progress, line.slice(PROGRESS_MARKER.length));

  const header = FILE_HEADER.exec(line)?.[1];

  if (header) return { ...progress, current: header, started: true };

  if (TEST_LINE.test(line) && progress.current) {
    const lastTest = new Map(progress.lastTest);

    lastTest.set(progress.current, line);

    return { ...progress, lastTest };
  }

  return progress;
};

const describeFile = (progress: Progress, file: string) => {
  const last = progress.lastTest.get(file);

  return last ? `${file}\n  last result: ${last}` : file;
};

export const stallReport = (progress: Progress, seconds: number): string => {
  const head = `bun test stalled: no output for ${seconds}s, in`;
  const files = [...progress.running];
  const [only] = files;

  if (!only && progress.ended.length > 0)
    return `${head} no running test file, after: ${progress.ended.join(", ")}`;

  if (!only && progress.current) return `${head} ${describeFile(progress, progress.current)}`;

  if (!only) {
    const where = progress.started
      ? "a test file that has not reported yet"
      : "before the first test file reported";

    return `${head} ${where}`;
  }

  if (files.length === 1) return `${head} ${describeFile(progress, only)}`;

  const list = files.map((file) => `- ${describeFile(progress, file)}`).join("\n");

  return `${head} ${files.length} files still running:\n${list}`;
};

/** A run ended by a signal says so: its exit code alone reads as an ordinary failure. */
export const signalReport = (progress: Progress, signal: NodeJS.Signals): string => {
  const last = progress.current ?? progress.ended.at(-1);
  const files = progress.running.size > 0 || !last ? [...progress.running] : [last];

  const where =
    files.length > 0
      ? `last in ${files.map((file) => describeFile(progress, file)).join(", ")}`
      : "before the first test file reported";

  return `bun test was killed by ${signal}, ${where}`;
};
