// Run by pbtSeed.slow.test.ts in its own `bun test`: prints what one property of each kind drew.
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { test } from "bun:test";
import fc from "fast-check";
import { pbtSeed } from "./pbt.ts";

test("fast-check draws", () => {
  const drawn: Array<number> = [];

  fc.assert(
    fc.property(fc.integer(), (n) => {
      drawn.push(n);
    }),
    { numRuns: 20, ...pbtSeed() }
  );
  console.log(`DRAWN fast-check seed=${pbtSeed().seed} ${drawn.join(",")}`);
});

const drawn: Array<number> = [];

propTest(
  "Tear draws",
  { maxRuns: 20 },
  property(gen.int({ min: 0, max: 1_000_000 }), (n) => {
    drawn.push(n);
  })
);

test("Tear report", () => {
  console.log(`DRAWN tear seed=${process.env.PBT_SEED} ${drawn.join(",")}`);
});
