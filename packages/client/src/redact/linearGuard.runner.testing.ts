import { redactCommand, redactText, redactUrls } from "./index.ts";
import { REDACT_LINEAR_CASES, SHELL_LINEAR_CASES, URL_LINEAR_CASES } from "./linear.testing.ts";

for (const entry of [...REDACT_LINEAR_CASES, ...SHELL_LINEAR_CASES]) {
  process.stdout.write(`${entry.label}\n`);
  redactText(entry.make(entry.guardSize));
}

for (const entry of SHELL_LINEAR_CASES) {
  process.stdout.write(`redactCommand ${entry.label}\n`);
  redactCommand(entry.make(entry.guardSize));
}

for (const entry of URL_LINEAR_CASES) {
  process.stdout.write(`redactUrls ${entry.label}\n`);
  redactUrls(entry.make(entry.guardSize));
}
