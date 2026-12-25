/** Commands of 1 MiB, each a stretch that repeats: read in a process of its own, so a hang can be stopped. */
import { leavesRunning } from "./leavesRunning.ts";

const LENGTH = 1_048_576;

/** What stands before the stretch, the stretch, and what stands after. */
export const LINEAR_CASES: ReadonlyArray<readonly [string, string, string]> = [
  ['node -e "', "child_process exec( ", '"'],
  ['python3 -c "', "child_process exec( ", '"'],
  ['node -e "', "require('child_process').exec('a');", '"'],
  ["perl -e 'system ", '\\"', "'"],
  ["perl -e 'system ", "\\`", "'"],
  ["python3 <<'A'\nsystem ", " ", "\nA\n"],
  ["cat <<A\n", "\t", "\nA\n"],
  ["", "cat <<A ", ""],
  ["bash -c '", "<<-A\\\n", "'"],
  ["python3 -c 'system ", '"""', "'"],
];

if (import.meta.main)
  for (const [before, stretch, after] of LINEAR_CASES) {
    console.log(JSON.stringify([before, stretch]));
    leavesRunning(before + stretch.repeat(LENGTH / stretch.length) + after);
  }
