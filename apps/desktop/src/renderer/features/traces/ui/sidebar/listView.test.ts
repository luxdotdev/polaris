import { TraceAvailability, type TracesSnapshot } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { Loaded } from "../../data/hooks.tsx";
import { FIXTURE_DETAILS } from "../../preview/fixtures.ts";
import { listedOf, traceListOf, TraceListView } from "./listView.ts";

const snapshot = (n: number): TracesSnapshot => ({
  availability: TraceAvailability.cases.Listening.make({}),
  userExported: false,
  endpoint: null,
  traces: FIXTURE_DETAILS.slice(0, n).map((d) => d.summary),
  total: n,
});

const NOW = snapshot(2);

const BEFORE = snapshot(3);

const ERROR = { code: "E-TRACES", message: "closed" };

const DOMAINS = {
  answer: [
    { status: "loading" },
    { status: "ready", value: snapshot(0) },
    { status: "ready", value: NOW },
    { status: "failed", error: ERROR },
  ] satisfies ReadonlyArray<Loaded<TracesSnapshot>>,
  last: [null, snapshot(0), BEFORE],
};

const some = (s: TracesSnapshot | null) => s !== null && s.traces.length > 0;

test("rows show exactly when this answer or the last list for this scope has some", () => {
  forEveryCombination(DOMAINS, ({ answer, last }) => {
    const view = traceListOf({ answer, last });
    const fromAnswer = answer.status === "ready";
    const expected = fromAnswer ? answer.value : last;

    expect(TraceListView.$is("Rows")(view)).toBe(fromAnswer ? some(answer.value) : some(last));

    if (TraceListView.$is("Rows")(view)) expect(view.traces).toBe(expected?.traces ?? []);
  });
});

test("a failure is named under rows, or alone, exactly when the watch failed", () => {
  forEveryCombination(DOMAINS, ({ answer, last }) => {
    const view = traceListOf({ answer, last });
    const named = TraceListView.$is("Rows")(view) ? view.failure !== null : false;

    expect(named || TraceListView.$is("Failed")(view)).toBe(answer.status === "failed");
    expect(TraceListView.$is("Failed")(view)).toBe(answer.status === "failed" && !some(last));
  });
});

test("the list reads as Reading exactly while it reads with no rows from before to keep", () => {
  forEveryCombination(DOMAINS, ({ answer, last }) => {
    const view = traceListOf({ answer, last });

    // A filter that matched nothing says nothing of the next one's rows: no "No traces yet" flash.
    expect(TraceListView.$is("Reading")(view)).toBe(answer.status === "loading" && !some(last));
    expect(TraceListView.$is("Empty")(view)).toBe(answer.status === "ready" && !some(answer.value));
    expect(listedOf(view) === null).toBe(
      TraceListView.$is("Reading")(view) || TraceListView.$is("Failed")(view)
    );
  });
});
