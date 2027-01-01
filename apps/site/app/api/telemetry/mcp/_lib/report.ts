/** A tool's answer as titled tables, rendered as text and as the same rows in `structuredContent`. */
import { Predicate } from "effect";

export type Cell = string | number | null;

export interface Column {
  readonly key: string;
  readonly label: string;
  /** How the text shows a number; the structured row keeps the number itself. */
  readonly format?: (value: number) => string;
}

export interface Section {
  readonly title: string;
  readonly note?: string;
  readonly columns: ReadonlyArray<Column>;
  readonly rows: ReadonlyArray<Readonly<Record<string, Cell>>>;
  /** Said in place of a table with no rows. */
  readonly empty: string;
}

export interface Report {
  /** The answer, in a sentence. */
  readonly answer: string;
  /** The window and filters the numbers cover. */
  readonly scope: string;
  readonly sections: ReadonlyArray<Section>;
}

export const TEXT_MAX = 16_000;

/** Room kept for the line that says what was cut. */
const CUT_ROOM = 200;

const cellText = (column: Column, value: Cell | undefined): string => {
  if (value === null || value === undefined) return "no data";

  return Predicate.isNumber(value) && column.format ? column.format(value) : String(value);
};

/** Renders a report within `TEXT_MAX`; rows past it leave both the text and the structure. */
export function render(report: Report) {
  const lines = [report.answer, report.scope];
  let left = TEXT_MAX - CUT_ROOM - report.answer.length - report.scope.length;
  let cut = 0;

  const add = (line: string) => {
    lines.push(line);
    left -= line.length + 1;
  };

  const sections = report.sections.map((section) => {
    add("");
    add(section.title);

    if (section.note !== undefined) add(section.note);

    if (section.rows.length === 0) add(section.empty);
    else add(section.columns.map((column) => column.label).join(" | "));

    const kept = [];

    for (const row of section.rows) {
      const line = section.columns.map((column) => cellText(column, row[column.key])).join(" | ");

      if (line.length + 1 > left) break;
      add(line);
      kept.push(row);
    }

    cut += section.rows.length - kept.length;

    return { title: section.title, rows: kept };
  });

  if (cut > 0)
    lines.push(
      "",
      `${cut} more rows cut to fit. Ask for fewer days, one channel or another \`by\`.`
    );

  return {
    text: lines.join("\n"),
    structured: { answer: report.answer, scope: report.scope, sections, rowsCut: cut },
  };
}
