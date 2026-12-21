import { describe, expect, test } from "bun:test";
import { emptySessionModel } from "../../../store/sessionModel.ts";
import { c1Record } from "../preview/graph.ts";
import { buildRail, plainFacts } from "./index.ts";
import type { TaskRow } from "./task.ts";
import { peekBodyOf } from "./workerPeek.ts";

const { tasks } = buildRail(c1Record(), plainFacts());

const rowOf = (id: string): TaskRow => {
  const row = tasks.find((t) => t.task.id === id);

  if (row === undefined) throw new Error(`no ${id}`);

  return row;
};

const B2 = { row: rowOf("B2"), workerHost: "local", model: undefined, message: null, well: null };

const SAID = { text: "On it.", live: false };

describe("what the worker preview shows", () => {
  test.each([
    ["no worker yet: the brief", { ...B2, row: rowOf("C1") }, "Brief"],
    ["its Host unknown", { ...B2, workerHost: null }, "NoHost"],
    ["nothing read yet", B2, "Opening"],
    ["an empty feed still catching up", { ...B2, model: emptySessionModel }, "Opening"],
    [
      "words from before while it catches up",
      { ...B2, model: emptySessionModel, message: SAID },
      "Worker",
    ],
    [
      "caught up with nothing said",
      { ...B2, model: { ...emptySessionModel, synchronized: true } },
      "Worker",
    ],
  ])("%s", (_, input, shown) => {
    const { _tag: tag }: { readonly _tag: string } = peekBodyOf(input);

    expect(tag).toBe(shown);
  });
});
