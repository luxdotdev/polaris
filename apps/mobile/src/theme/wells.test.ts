import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const styleOf = (file: string, name: string): string => {
  const source = readFileSync(join(import.meta.dir, "..", file), "utf8");
  const body = new RegExp(`\\n  ${name}: \\{([^}]*)\\}`, "u").exec(source)?.[1];

  if (body === undefined) throw new Error(`${file} has no style "${name}"`);

  return body;
};

// DESIGN.md, Cards: a tonal well is set off by its fill, so it draws no hairline in its card.
test.each([
  ["the completion card's readout", "constellation/stats/CompletionCard.tsx", "readout"],
  ["a failed link's message", "link/ScanSheet.tsx", "failure"],
])("%s is a tonal well with no perimeter border", (_, file, name) => {
  const style = styleOf(file, name);

  expect(style).toContain("backgroundColor: colours.well");
  expect(style).not.toMatch(/border\w*(?:Width|Color)/u);
});
