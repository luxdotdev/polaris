import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { myers } from "./myers.ts";

const seq = gen.array(gen.int({ min: 0, max: 3 }), { minLength: 0, maxLength: 12 });

const lcs = (a: ReadonlyArray<number>, b: ReadonlyArray<number>): number => {
  const t = Array.from({ length: a.length + 1 }, () =>
    Array.from({ length: b.length + 1 }, () => 0)
  );

  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);

  return t[0]![0]!;
};

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x51a7_d1ffn };

propTest(
  "myers is a valid, minimal edit script",
  prOptions,
  property(seq, seq, (a, b) => {
    const ops = myers(a.length, b.length, (i, j) => a[i] === b[j]);
    let ia = 0;
    let ib = 0;

    for (const op of ops) {
      if (op.type === "equal") {
        expect(op.a, "equal-a-in-order").toBe(ia++);
        expect(op.b, "equal-b-in-order").toBe(ib++);
        expect(a[op.a], "equal-really-equal").toBe(b[op.b]);
      } else if (op.type === "delete") expect(op.a, "delete-in-order").toBe(ia++);
      else expect(op.b, "insert-in-order").toBe(ib++);
    }

    expect([ia, ib], "covers-both").toEqual([a.length, b.length]);
    const edits = ops.filter((o) => o.type !== "equal").length;
    expect(edits, "minimal").toBe(a.length + b.length - 2 * lcs(a, b));
  }).example([
    [0, 1, 2, 0, 1, 1, 0],
    [2, 1, 0, 1, 0, 2],
  ])
);
