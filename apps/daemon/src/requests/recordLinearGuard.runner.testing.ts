import { MASK } from "./format/variables.ts";
import { masker } from "./record.ts";
import { scrubPathAndQuery } from "./scrub.ts";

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
  {
    label: "encoded-path",
    run: () => {
      const segment = "https%253A%252F%252Fbob%253Aa1b2c3%2540h/";
      const out = scrubPathAndQuery(`/${segment.repeat(20_000)}?${"a='b'&".repeat(50_000)}`);

      if (out.includes("a1b2c3")) throw new Error("an encoded login was not scrubbed");
    },
  },
] as const;

if (import.meta.main) {
  for (const entry of RECORD_LINEAR_CASES) {
    process.stdout.write(`${entry.label}\n`);
    entry.run();
  }
}
