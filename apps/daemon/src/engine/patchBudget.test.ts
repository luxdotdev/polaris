import { describe, expect, test } from "bun:test";
import { TurnItem } from "@polaris/protocol";
import { TurnPatchBudgets } from "./patchBudget.ts";

const header = "@@ -0,0 +1,1 @@\n";

const patch = {
  diff: `${header}+${"x".repeat(64 * 1024 - header.length - 2)}\n`,
  added: 1,
  removed: 0,
  truncated: false,
};

const counts = { diff: "", added: 1, removed: 0, truncated: true };

const change = (id: string) =>
  TurnItem.cases.FileChange.make({
    id,
    changes: [{ path: `${id}.ts`, kind: "add", patch }],
    status: "completed",
  });

const kept = (item: TurnItem) =>
  TurnItem.guards.FileChange(item) ? item.changes[0]?.patch : undefined;

describe("a Turn's patch budget", () => {
  test("past 2 MiB of patch text a Turn's later changes keep counts only", () => {
    const budgets = new TurnPatchBudgets();
    expect(patch.diff).toHaveLength(64 * 1024);
    const items = Array.from({ length: 34 }, (_, i) => budgets.take("s:t1", change(`f${i}`)));
    expect(items.map(kept)).toEqual([...Array.from({ length: 32 }, () => patch), counts, counts]);
  });

  test("each Turn has its own budget, and a new Turn starts afresh", () => {
    const budgets = new TurnPatchBudgets();

    const fill = (turn: string) =>
      Array.from({ length: 40 }, (_, i) => budgets.take(turn, change(`${turn}-${i}`)));

    // 40 changes of about 64 KB: past the 2 MiB budget.
    expect(kept(fill("s:t1").at(-1) ?? change("x"))?.truncated).toBe(true);
    expect(kept(budgets.take("s:t2", change("b")))?.truncated).toBe(false);
    budgets.end("s:t1");
    expect(kept(budgets.take("s:t1", change("d")))?.truncated).toBe(false);
  });

  test("a command's changes spend the same budget, and completing again doesn't spend twice", () => {
    const budgets = new TurnPatchBudgets();

    const command = (id: string) =>
      TurnItem.cases.CommandExecution.make({
        id,
        command: "python3 edit.py",
        cwd: "/w",
        output: "",
        exitCode: 0,
        status: "completed",
        changes: [{ path: `${id}.ts`, kind: "add", patch }],
      });

    const patchOf = (item: TurnItem) =>
      TurnItem.guards.CommandExecution(item) ? item.changes?.[0]?.patch : undefined;

    for (let i = 0; i < 16; i++) expect(kept(budgets.take("s:t1", change(`f${i}`)))).toEqual(patch);

    // Both deliveries of the same completion leave room for 15 more commands.
    for (let i = 0; i < 2; i++)
      expect(patchOf(budgets.take("s:t1", command("again")))).toEqual(patch);

    for (let i = 0; i < 15; i++)
      expect(patchOf(budgets.take("s:t1", command(`c${i}`)))).toEqual(patch);

    expect(patchOf(budgets.take("s:t1", command("again")))).toEqual(patch);
    expect(kept(budgets.take("s:t1", change("over")))).toEqual(counts);
    expect(patchOf(budgets.take("s:t1", command("over-command")))).toEqual(counts);
  });
});
