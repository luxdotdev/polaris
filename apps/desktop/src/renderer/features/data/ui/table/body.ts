/**
 * What the Table tab's body shows, decided once from the describe, the view, the filter and the
 * pages (ADR 0145): the grid's footer and its empty state read the same answer as the body.
 */
import { Data } from "effect";
import type { Loaded } from "../../data/hooks.tsx";
import type { Pages } from "./usePages.ts";
import type { TableViewKind } from "./state.ts";

/** The rows' footer: reading the first page, more to come, every row read, or the next page failed. */
export type RowsFooter = Data.TaggedEnum<{
  Loading: Record<never, never>;
  More: Record<never, never>;
  All: Record<never, never>;
  MoreFailed: { readonly error: string };
}>;

export const RowsFooter = Data.taggedEnum<RowsFooter>();

export type TableBody = Data.TaggedEnum<{
  DescribeFailed: { readonly error: string };
  /** The describe answered with something other than this table's detail. */
  NoDetail: Record<never, never>;
  Describing: Record<never, never>;
  Structure: Record<never, never>;
  FilterProblem: { readonly problem: string };
  /** The first page failed, so there are no rows to keep. */
  RowsFailed: { readonly error: string };
  Rows: { readonly footer: RowsFooter };
}>;

export const TableBody = Data.taggedEnum<TableBody>();

export interface TableBodyInput {
  readonly described: Loaded<unknown>["status"];
  readonly describeError: string | null;
  readonly detail: boolean;
  readonly view: TableViewKind;
  readonly problem: string | null;
  readonly pages: Pages["status"];
  readonly pagesError: string | null;
  /** Rows are on screen. */
  readonly rows: boolean;
  readonly done: boolean;
}

const QUERY_FAILED = "The query failed";

const rowsOf = (input: TableBodyInput): TableBody => {
  if (input.described === "loading" || input.pages === "loading")
    return TableBody.Rows({ footer: RowsFooter.Loading() });

  const error = input.pagesError ?? QUERY_FAILED;

  if (input.pages === "failed")
    return input.rows
      ? TableBody.Rows({ footer: RowsFooter.MoreFailed({ error }) })
      : TableBody.RowsFailed({ error });

  return TableBody.Rows({ footer: input.done ? RowsFooter.All() : RowsFooter.More() });
};

export const tableBodyOf = (input: TableBodyInput): TableBody => {
  if (input.described === "failed")
    return TableBody.DescribeFailed({ error: input.describeError ?? "The describe failed" });

  if (input.described === "ready" && !input.detail) return TableBody.NoDetail();

  if (input.view === "structure")
    return input.described === "loading" ? TableBody.Describing() : TableBody.Structure();

  if (input.problem !== null) return TableBody.FilterProblem({ problem: input.problem });

  return rowsOf(input);
};

/** The first page is read, so a staged row not among the rows is one the Host doesn't hold. */
export const rowsRead = (body: TableBody) =>
  TableBody.$is("Rows")(body) && !RowsFooter.$is("Loading")(body.footer);
