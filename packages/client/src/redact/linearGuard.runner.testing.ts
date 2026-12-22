import { redactText } from "./index.ts";
import { REDACT_LINEAR_CASES } from "./linear.testing.ts";

for (const entry of REDACT_LINEAR_CASES) {
  process.stdout.write(`${entry.label}\n`);
  redactText(entry.make(entry.guardSize));
}
