import { MASK } from "./format/variables.ts";
import { masker } from "./record.ts";

export const RECORD_LINEAR_CASES = [
  {
    label: "escape-heavy-secret",
    run: () => {
      const s = `${"\\".repeat(24)}y`;
      const out = masker([s]).body(`${"\\".repeat(20_000)}${s}`);

      if (!out.endsWith(MASK)) throw new Error("escape-heavy secret was not masked");
    },
  },
  {
    label: "decoded-long-line",
    run: () => {
      const line = `${"a%".repeat(400_000)}${"Q".repeat(400_000)}`;
      const out = masker(["hunter2"]).body(line);

      if (out !== line) throw new Error("decoded long line changed unexpectedly");
    },
  },
] as const;

if (import.meta.main) {
  for (const entry of RECORD_LINEAR_CASES) {
    process.stdout.write(`${entry.label}\n`);
    entry.run();
  }
}
