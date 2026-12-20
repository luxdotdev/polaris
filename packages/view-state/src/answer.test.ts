import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { answered, answerFor } from "./answer.ts";
import { forEveryCombination } from "./enumerate.testing.ts";

// 14-9's simulator hub: a status belongs to the hub it was reported for.
interface Hub {
  readonly epoch: number;
  readonly port: number;
}

describe("an answer belongs to the input it was asked for (03-1, 14-9, 17-6)", () => {
  test("it shows exactly for an equal input, a fresh copy included, and never for another", () => {
    forEveryCombination(
      { askedEpoch: [1, 2], askedPort: [5000, 5001], nowEpoch: [1, 2], nowPort: [5000, 5001] },
      (c) => {
        const answer = answered<Hub, string>({ epoch: c.askedEpoch, port: c.askedPort }, "booted");
        const shown = answerFor(answer, { epoch: c.nowEpoch, port: c.nowPort });
        const same = c.askedEpoch === c.nowEpoch && c.askedPort === c.nowPort;

        expect(shown).toEqual(same ? Option.some("booted") : Option.none());
      }
    );
  });

  test("no answer yet is None, and a caller's own rule decides sameness", () => {
    const byTable = (a: { readonly table: string }, b: { readonly table: string }) =>
      a.table.toLowerCase() === b.table.toLowerCase();

    expect([
      answerFor(null, { table: "users" }),
      answerFor(answered({ table: "Users" }, 3), { table: "users" }, byTable),
    ]).toEqual([Option.none(), Option.some(3)]);
  });
});
