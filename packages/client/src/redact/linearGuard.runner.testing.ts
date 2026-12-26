import { redactCommand, redactText, redactUrls } from "./index.ts";
import {
  REDACT_LINEAR_CASES,
  type RedactLinearCase,
  SHELL_LINEAR_CASES,
  URL_LINEAR_CASES,
} from "./linear.testing.ts";

const runs = (
  name: string,
  run: (text: string) => string,
  cases: ReadonlyArray<RedactLinearCase>
) =>
  cases.map(({ label, make, guardSize }) => ({
    label: `${name} ${label}`,
    run: () => run(make(guardSize)),
  }));

/** Every input the guard gives an entry point, in the order it runs them. */
export const GUARD_RUNS = [
  ...runs("redactText", redactText, [...REDACT_LINEAR_CASES, ...SHELL_LINEAR_CASES]),
  ...runs("redactCommand", redactCommand, SHELL_LINEAR_CASES),
  ...runs("redactUrls", redactUrls, URL_LINEAR_CASES),
];

// As a program it runs one part of them: the arguments are the part's first index and its end.
if (import.meta.main) {
  const [from, to] = process.argv.slice(2).map(Number);

  for (const { label, run } of GUARD_RUNS.slice(from, to)) {
    process.stdout.write(`${label}\n`);
    run();
  }
}
