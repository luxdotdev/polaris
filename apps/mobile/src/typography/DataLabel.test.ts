import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

const SRC = join(import.meta.dir, "..");

/** Words drawn in caps: a style's `uppercase`, text cased by hand, or a label typed in caps. */
const CAPS = [
  /textTransform:\s*"uppercase"/u,
  /\{[\w.]+\.toUpperCase\(\)\}/u,
  /<Text\b[^>]*>\s*[A-Z]{2}[A-Z ]*\s*<\/Text>/u,
] as const;

const drawsCaps = (source: string) => CAPS.some((caps) => caps.test(source));

test.each([
  [`kicker: { textTransform: "uppercase" }`],
  [`<Text style={styles.kicker}>{group.category.toUpperCase()}</Text>`],
  [`<Text style={styles.kicker}>\n  LAST FAILURE\n</Text>`],
])("the scan sees caps in %s", (source) => {
  expect(drawsCaps(source)).toBe(true);
});

test("every caps label is a DataLabel, so they share one size, weight and tracking", () => {
  const files = [...new Glob("**/*.tsx").scanSync(SRC)].filter((file) =>
    drawsCaps(readFileSync(join(SRC, file), "utf8"))
  );

  expect(files).toEqual(["typography/DataLabel.tsx"]);
});
