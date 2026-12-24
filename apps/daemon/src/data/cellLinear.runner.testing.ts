/** Runs each scrub of a cell over long runs that once took quadratic time; see the slow test. */
import { DataValueTags } from "@polaris/protocol";
import { dataValue } from "../mcp/tools/dataFormat.ts";
import { maskJsonCredentials } from "./jsonCredentials.ts";
import { scrubCellText } from "./cellText.ts";
import { scrubWriteValue } from "./writeRedaction.ts";

const SIZE = 512 * 1024;

const RUNS = {
  spaces: " ",
  tabs: "\t",
  newlines: "\n",
  "CRLF line ends": "\r\n",
  "no-break spaces": "\u00a0",
  "mixed blanks": " \t\n",
  "words and blanks": "lorem  \n",
  "netrc machines": "machine a login b ",
  "netrc passwords": "password ",
  arrows: "a => ",
  "arrows before a quote": 'a=>"',
  "ENV lines": "ENV A\n",
  "PHP strings": 's:1:"a";s:1:"',
  "escaped quotes": '\\"',
  "JSON keys": '"a" : ',
};

const json = (text: string) => DataValueTags.cases.Json.make({ text });

const SCRUBS = {
  "a cell's text": (text: string) => scrubCellText(text, []),
  "a write preview's text": (text: string) => scrubWriteValue(text, []),
  "a write preview's JSON": (text: string) => scrubWriteValue(json(text), []),
  "JSON keys": (text: string) => maskJsonCredentials(text, () => false),
  "an agent's JSON cell": (text: string) => dataValue(json(text)),
};

export const CELL_LINEAR_CASES = Object.entries(SCRUBS).flatMap(([scrub, run]) =>
  Object.entries(RUNS).flatMap(([label, unit]) =>
    // An opened string or netrc entry before the run starts the scans that cross it.
    ["", '"', "machine a"].map((opening) => ({
      label: `${scrub}: ${label} after ${JSON.stringify(opening)}`,
      run: () => run(opening + unit.repeat(SIZE / unit.length)),
    }))
  )
);

if (import.meta.main)
  for (const entry of CELL_LINEAR_CASES) {
    process.stdout.write(`${entry.label}\n`);
    entry.run();
  }
