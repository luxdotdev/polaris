/**
 * What the sidebar's trace list shows (14-17, ADR 0145): the current watch's answer, else the last
 * list read for the same Agent Session and scope, so a new filter keeps the rows while it reads
 * and a scope switch never lists the other scope's traces.
 */
import type { TraceSummary, TracesSnapshot } from "@polaris/protocol";
import { Data } from "effect";
import type { IpcError } from "../../../../../shared/api.ts";
import type { Loaded } from "../../data/hooks.tsx";

export type TraceListView = Data.TaggedEnum<{
  Reading: Record<never, never>;
  /** `failure` names a watch that ended in error under rows it listed before. */
  Rows: {
    readonly traces: ReadonlyArray<TraceSummary>;
    readonly total: number;
    readonly failure: IpcError | null;
  };
  Empty: Record<never, never>;
  Failed: { readonly error: IpcError };
}>;

export const TraceListView = Data.taggedEnum<TraceListView>();

export interface TraceListInput {
  readonly answer: Loaded<TracesSnapshot>;
  /** The last list read for this session and scope, under any filter; null before one. */
  readonly last: TracesSnapshot | null;
}

const listOf = (snapshot: TracesSnapshot, failure: IpcError | null): TraceListView =>
  snapshot.traces.length === 0
    ? TraceListView.Empty()
    : TraceListView.Rows({ traces: snapshot.traces, total: snapshot.total, failure });

export const traceListOf = ({ answer, last }: TraceListInput): TraceListView => {
  if (answer.status === "ready") return listOf(answer.value, null);

  if (answer.status === "failed")
    return last !== null && last.traces.length > 0
      ? listOf(last, answer.error)
      : TraceListView.Failed({ error: answer.error });

  // An empty last list says nothing of the filter being read; only rows are worth keeping.
  return last !== null && last.traces.length > 0 ? listOf(last, null) : TraceListView.Reading();
};

const NONE_LISTED: ReadonlyArray<TraceSummary> = [];

/** The rows the list shows, for the stores the trace bar and waterfall read; null with none. */
export const listedOf = (view: TraceListView): ReadonlyArray<TraceSummary> | null =>
  TraceListView.$match(view, {
    Rows: ({ traces }) => traces,
    Empty: () => NONE_LISTED,
    Reading: () => null,
    Failed: () => null,
  });
