import { expect, test } from "bun:test";
import { porterStem } from "./porter";

// Expected stems from Porter's 1980 paper and his published sample vocabulary.
const cases: ReadonlyArray<readonly [string, string]> = [
  ["caresses", "caress"],
  ["ponies", "poni"],
  ["cats", "cat"],
  ["agreed", "agre"],
  ["plastered", "plaster"],
  ["motoring", "motor"],
  ["sing", "sing"],
  ["conflated", "conflat"],
  ["hopping", "hop"],
  ["falling", "fall"],
  ["filing", "file"],
  ["happy", "happi"],
  ["relational", "relat"],
  ["conditional", "condit"],
  ["generalization", "gener"],
  ["hopeful", "hope"],
  ["goodness", "good"],
  ["revival", "reviv"],
  ["adjustment", "adjust"],
  ["adoption", "adopt"],
  ["probate", "probat"],
  ["controlling", "control"],
  ["running", "run"],
  ["approve", "approv"],
  ["approval", "approv"],
  ["approvals", "approv"],
];

test.each(cases)("%s stems to %s", (word, stem) => {
  expect(porterStem(word)).toBe(stem);
});
