import { proseParts } from "./prose.ts";
import { PROSE_LINEAR_CASES } from "./proseLinear.testing.ts";

const SIZE = 2_000_000;

for (const [name, make] of PROSE_LINEAR_CASES) {
  process.stdout.write(`${name}\n`);
  const text = make(SIZE);

  if (
    proseParts(text)
      .map((p) => p.text)
      .join("") !== text
  )
    throw new Error(`${name}: the parts don't join back to the text`);
}
