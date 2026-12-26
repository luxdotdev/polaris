import { test } from "bun:test";
import { redactCommand, redactText, redactUrls } from "./index.ts";
import {
  expectLinear,
  REDACT_LINEAR_CASES,
  SHELL_LINEAR_CASES,
  URL_LINEAR_CASES,
} from "./linear.testing.ts";

// V-241: each shape rescanned the rest of the text per match, so 1 MiB took minutes. A ratio, not a
// budget: CI runners ran linear shapes past 1 s (ENG-1443).

/** Six timed runs per shape; a 2-core CI runner needs far more than bun's 5 s default. */
const LINEAR_TIMEOUT_MS = 120_000;

test.each(
  [...REDACT_LINEAR_CASES, ...SHELL_LINEAR_CASES].map((entry) => [entry.label, entry] as const)
)(
  "redactText stays linear on %s",
  (_label, entry) => {
    expectLinear(entry.make, redactText, entry.nightlySize);
  },
  LINEAR_TIMEOUT_MS
);

test.each(SHELL_LINEAR_CASES.map((entry) => [entry.label, entry] as const))(
  "redactCommand stays linear on %s",
  (_label, entry) => {
    expectLinear(entry.make, redactCommand, entry.nightlySize);
  },
  LINEAR_TIMEOUT_MS
);

test.each(URL_LINEAR_CASES.map((entry) => [entry.label, entry] as const))(
  "redactUrls stays linear on %s",
  (_label, entry) => {
    expectLinear(entry.make, redactUrls, entry.nightlySize);
  },
  LINEAR_TIMEOUT_MS
);
