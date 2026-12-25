/** Commands of 1 MiB, each a stretch that repeats: read in a process of its own, so a hang can be stopped. */
import { commandDirectories } from "./commandDirectories.ts";

const LENGTH = 1_048_576;

/** What stands before the stretch, and the stretch. */
export const LINEAR_CASES: ReadonlyArray<readonly [string, string]> = [
  ["", "\n"],
  ["", " "],
  ["", ";\t"],
  ["", "then "],
  ["", "do\n"],
  ["", "'\n"],
  ["", "cd a;"],
  ["", "cd a\n"],
  ["cd ", " "],
  ["cd -- ", " "],
  ["cd ", "-- "],
  ["cd ", "a"],
  ["cd '", " "],
  ["", "env "],
  ["env ", "-a "],
  ["env -", "a"],
  ["env ", "\\\n"],
];

if (import.meta.main)
  for (const [before, stretch] of LINEAR_CASES) {
    console.log(JSON.stringify([before, stretch]));
    commandDirectories(before + stretch.repeat(Math.ceil(LENGTH / stretch.length)), "/repo");
  }
