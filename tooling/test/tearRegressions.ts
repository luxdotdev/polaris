/**
 * Committed Tear finds: `<name>.tear.regressions.json` beside `<name>.tear.ts` holds the `tpbt1_`
 * tokens `tear.ts` replays before it explores.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { Schema } from "effect";

const ROOT = resolve(import.meta.dir, "../..");

const Regression = Schema.Struct({
  token: Schema.String.check(Schema.isPattern(/^tpbt1_[A-Za-z0-9_-]+$/)),
  issue: Schema.String.check(Schema.isPattern(/^ENG-\d+$/)),
});

export type TearRegression = typeof Regression.Type & { readonly file: string };

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.NonEmptyArray(Regression)), {
  onExcessProperty: "error",
});

export const TEAR_REGRESSIONS_FILE = /\.tear\.regressions\.json$/;

export const tearFileOf = (regressions: string): string =>
  regressions.replace(TEAR_REGRESSIONS_FILE, ".tear.ts");

const regressionsFileOf = (file: string): string => file.replace(/\.ts$/, ".regressions.json");

/** The tokens to replay for `files`, model tests relative to `cwd`; throws on a malformed file. */
export const readTearRegressions = (
  cwd: string,
  files: ReadonlyArray<string>
): ReadonlyArray<TearRegression> =>
  files.flatMap((file) => {
    const path = resolve(cwd, regressionsFileOf(file));

    if (!existsSync(path)) return [];

    try {
      return decode(readFileSync(path, "utf8")).map((entry) => ({ ...entry, file }));
    } catch (cause) {
      throw new Error(
        `${path} is malformed. It is a JSON array of the entries a failing run prints, each with its issue: {"token":"tpbt1_…","issue":"ENG-123"}. ${String(cause)}`,
        { cause }
      );
    }
  });

const REPLAY = /^\s*replay: tear test (\S+\.tear\.ts) .*--replay (tpbt1_[A-Za-z0-9_-]+)/;

/** For a failure's `replay:` line, the entry to commit, as `tooling/ci/ciRed.ts` reads it. */
export const regressionEntryIn = (cwd: string, line: string): string | null => {
  const [, file, token] = REPLAY.exec(line) ?? [];

  if (file === undefined || token === undefined) return null;

  const where = relative(ROOT, join(cwd, regressionsFileOf(file)))
    .split(sep)
    .join("/");

  return `Regression entry for ${where}: ${JSON.stringify({ token, issue: "ENG-" })}`;
};
