import { TurnItem } from "@polaris/protocol";
import { describe, expect, test } from "bun:test";
import { summaryText } from "./gitClauses.ts";
import { completedItemView, type ItemView } from "./items.ts";
import { groupItems } from "./runs.ts";

const read = (id: string): ItemView =>
  completedItemView(
    TurnItem.cases.ToolCall.make({
      id,
      name: "Read",
      kind: "read",
      mcp: null,
      input: { file_path: `src/${id}.ts` },
      output: null,
      status: "completed",
    })
  );

const shell = (id: string, command: string, output: string, exitCode = 0): ItemView => ({
  kind: "command",
  id,
  live: false,
  command,
  output,
  exitCode,
  status: exitCode === 0 ? "completed" : "failed",
});

const COMMIT_PUSH = shell(
  "g1",
  "git commit -m 'Add invoice export' && git push -u origin invoice-export",
  "[invoice-export 1a2b3c4] Add invoice export\n 1 file changed\nTo github.com:acme/billing-api.git\n * [new branch]      invoice-export -> invoice-export"
);

const PR = shell(
  "g2",
  `gh pr create --repo acme/billing-api --title "Add invoice export" --fill`,
  "https://github.com/acme/billing-api/pull/123\n"
);

const summaries = (items: ReadonlyArray<ItemView>) =>
  groupItems(items).map((entry) =>
    entry.kind === "run"
      ? summaryText(entry.summary)
      : `item:${entry.kind === "item" ? entry.item.id : entry.kind}`
  );

describe("git results in a tool run's summary", () => {
  test("they follow the counts, and a git command isn't also a command", () => {
    const [entry] = groupItems([
      read("a"),
      read("b"),
      shell("t", "bun test", "ok"),
      COMMIT_PUSH,
      PR,
    ]);

    expect(entry?.kind === "run" ? entry.summary : null).toEqual([
      {
        kind: "text",
        text: "Read 2 files, ran 1 command, committed 1a2b3c4, pushed to invoice-export, opened ",
      },
      {
        kind: "pr",
        title: "Add invoice export",
        number: 123,
        url: "https://github.com/acme/billing-api/pull/123",
      },
    ]);
  });

  test("a lone git command reads as its clauses on a run's row", () => {
    const push = shell(
      "p",
      "git push upstream main:release/2.4",
      "To github.com:acme/billing-api.git\n * [new branch]      main -> release/2.4"
    );

    expect(summaries([push])).toEqual(["Pushed to release/2.4 on upstream"]);
  });

  test("a git command that did nothing to tell counts as a command, and alone keeps its row", () => {
    const status = shell("s", "git status --short", " M src/a.ts");
    const quiet = shell("q", "git push -q", "");

    expect(summaries([read("a"), status, quiet])).toEqual(["Read 1 file, ran 2 commands"]);
    expect(summaries([status])).toEqual(["item:s"]);
  });

  test("several commits and pushes to one remote share a clause", () => {
    const two = shell(
      "c",
      "git commit -m One && git commit -m Two && git push",
      "[main 1a2b3c4] One\n[main 5d6e7f8] Two\nTo github.com:acme/billing-api.git\n   0a0a0a0..5d6e7f8  main -> main"
    );

    const again = shell(
      "d",
      "git push origin HEAD:release/2.4",
      "To github.com:acme/billing-api.git\n * [new branch]      HEAD -> release/2.4"
    );

    expect(summaries([two, again])).toEqual([
      "Committed 1a2b3c4 and 5d6e7f8, pushed to main and release/2.4",
    ]);
  });

  test("clauses keep the order the steps ran: a push, then a commit", () => {
    const pushFirst = shell(
      "o",
      "git push && git commit -m 'Round totals'",
      "To github.com:acme/billing-api.git\n   0a0a0a0..1a2b3c4  main -> main\n[main 5d6e7f8] Round totals\n 1 file changed"
    );

    expect(summaries([pushFirst])).toEqual(["Pushed to main, committed 5d6e7f8"]);
  });

  test("a failed git command keeps its own row", () => {
    const failed = shell(
      "f",
      "git commit -m Fix && git push",
      "[main 9f8e7d6] Fix\nTo github.com:acme/billing-api.git\n ! [rejected]        main -> main (fetch first)",
      1
    );

    expect(summaries([read("a"), read("b"), failed])).toEqual(["Read 2 files", "item:f"]);
  });
});
