import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { expect } from "bun:test";
import { externalUrl } from "../../../../shared/externalUrl.ts";
import { outputRuns } from "./outputLinks.ts";

const PIECE = gen.constantFrom(
  "https://",
  "http://",
  "javascript:",
  "file://",
  "a.dev",
  "localhost:3000",
  "user@",
  "src/",
  "a.ts",
  ":12",
  ":3",
  "(4,5)",
  "C:\\",
  "\\\\",
  "../",
  "~/",
  "/",
  ")",
  ".",
  " ",
  '"',
  "(",
  "\t",
  " M ",
  " | 4 ++",
  "\n",
  "\u202e",
  "\u001b[0m",
  "é"
);

propTest(
  "a command's output keeps every character, and each URL link is one the app may open",
  property(gen.array(PIECE, { minLength: 0, maxLength: 24 }), gen.bool(), (pieces, windows, cx) => {
    const text = pieces.join("");
    const runs = outputRuns(text, windows);

    expect(runs.map((run) => run.text).join(""), "text unchanged").toBe(text);

    for (const run of runs) {
      cx.collect(run.kind);
      expect(run.text.length, "no empty run").toBeGreaterThan(0);

      if (run.kind === "url") expect(externalUrl(run.text), "opens what it shows").toBe(run.url);

      if (run.kind === "file") {
        expect(/[^\S ]|:\/\//.test(run.path), "one line, no scheme").toBe(false);
        expect(/^[\\/]{2}/.test(run.path), "no network share").toBe(false);
      }
    }
  })
);
