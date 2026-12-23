/** What a red job's log says replays its failure, and how the issue asks for it to be kept. */

export interface Replay {
  /**
   * `entry`: a regression entry a model test printed. `property`: a Tear property's replay command.
   * `run`: the command that repeats the whole seeded run.
   */
  readonly kind: "entry" | "property" | "run";
  /** The regressions file an entry goes in; empty otherwise. */
  readonly file: string;
  readonly line: string;
}

/** Printed by `pbtAssert` (`apps/daemon/src/verification/pbt.ts`) and `tooling/test/tear.ts`. */
const ENTRY = /^Regression entry for (\S+\.regressions\.json): (\{.*\})$/;

const PROPERTY = /^\s*Replay natively:\s+(PBT_REPLAY=tpbt1_.*\S)\s*$/;

/** The nightly's seeded steps print it before they run. */
const RUN = /^Replay the run: (.*\S)\s*$/;

/** Entries and commands shown per kind; the job log has the rest. */
export const MAX_REPLAYS = 20;

/** The replay on one line of a job log, its prefixes already removed. */
export const replayIn = (line: string): Replay | undefined => {
  const entry = ENTRY.exec(line);

  if (entry?.[1] && entry[2]) return { kind: "entry", file: entry[1], line: entry[2] };
  const property = PROPERTY.exec(line)?.[1];

  if (property) return { kind: "property", file: "", line: property };
  const run = RUN.exec(line)?.[1];

  return run ? { kind: "run", file: "", line: run } : undefined;
};

/** The same failure prints its replay more than once: a scheduled pass, bun's summary. */
export const distinctReplays = (replays: ReadonlyArray<Replay>): ReadonlyArray<Replay> => [
  ...new Map(replays.map((replay) => [`${replay.file} ${replay.line}`, replay])).values(),
];

const section = (heading: string, lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  if (lines.length === 0) return [];
  const more = lines.length - MAX_REPLAYS;

  return [
    "",
    heading,
    ...lines.slice(0, MAX_REPLAYS).map((line) => `- ${line}`),
    ...(more > 0 ? [`- …and ${more} more in the job's log`] : []),
  ];
};

/** The issue's part on replaying; empty when the log names no replay. */
export const replaySection = (replays: ReadonlyArray<Replay>): ReadonlyArray<string> => {
  const of = (kind: Replay["kind"]) => replays.filter((replay) => replay.kind === kind);

  return [
    ...section(
      "Commit each of these as a regression entry in the PR that fixes it, with this issue's ID as its `issue`. The file is a JSON array beside the test, and every later run replays it first (CONTRIBUTING.md, Regression entries):",
      of("entry").map(({ file, line }) => `\`${file}\`: \`${line}\``)
    ),
    ...section(
      "Tear properties: replay with this, then pin the minimal input with `.example([...])`:",
      of("property").map(({ line }) => `\`${line}\``)
    ),
    ...section(
      "To repeat the whole run:",
      of("run").map(({ line }) => `\`${line}\``)
    ),
  ];
};
