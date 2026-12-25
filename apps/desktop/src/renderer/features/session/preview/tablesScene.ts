/**
 * The `tables` scene (ENG-1846): Markdown tables that are hard to fit, for
 * `scripts/tableScreens.ts`: long paths beside prose, many columns, long unbroken words, and a
 * small one that fits as it is.
 */
import { TurnItem } from "@polaris/protocol";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { model, session, turn, view } from "./fixtures.ts";

const FINDINGS = [
  "| # | Severity | Category | Location | Finding | Fix |",
  "| - | --- | --- | --- | --- | --- |",
  '| 1 | High | Purpose | `site/src/styles/global.css:45` | "Start the tour" scrolls past 17 sections in 1.6 seconds, a blur of the whole story | Jump there instantly |',
  "| 2 | Medium | Easing | `site/src/components/story/sections/TimelineChart.tsx:1284` | Only the first bar eases | Give each bar the same curve, and stop at the end |",
].join("\n");

const COLUMNS = Array.from({ length: 9 }, (_, n) => `Region ${n + 1}`);

const row = (cells: ReadonlyArray<string>) => `| ${cells.join(" | ")} |`;

const WIDE = [
  row(COLUMNS),
  row(COLUMNS.map(() => "---")),
  row(COLUMNS.map(() => "Served from the nearest copy, then checked")),
].join("\n");

const UNBROKEN = [
  "| Key | Value |",
  "| --- | --- |",
  `| digest | ${"9f86d081884c7d65".repeat(8)} |`,
  `| address | https://harbor.example.com/${"library/".repeat(16)} |`,
].join("\n");

const SMALL = [
  "| Case | Time |",
  "| --- | ---: |",
  "| Replay | 12 ms |",
  "| Snapshot | 4 ms |",
].join("\n");

export const tables = (): SessionModel => {
  const s = session("s-tables", { title: "Review the story page's motion", turnCount: 1 });

  return model({
    session: s,
    turns: [
      view(turn(s.id, 1, "What did the review find?", "completed"), [
        TurnItem.cases.AssistantMessage.make({
          id: "t1",
          text: [FINDINGS, SMALL, WIDE, UNBROKEN].join("\n\n"),
        }),
      ]),
    ],
  });
};
