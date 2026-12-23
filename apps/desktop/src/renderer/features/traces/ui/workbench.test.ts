import { TraceAvailability, type TracesSnapshot } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { Loaded } from "../data/hooks.tsx";
import type { SetupState } from "../model/setup.ts";
import { FIXTURE_DETAILS } from "../preview/fixtures.ts";
import { NoTraceView, type WorkbenchInput, workbenchOf, WorkbenchView } from "./workbench.ts";

const ERROR = { code: "E-TRACES", message: "broke" };

const listed = (n: number): Loaded<TracesSnapshot> => ({
  status: "ready",
  value: {
    availability: TraceAvailability.cases.Listening.make({}),
    userExported: false,
    endpoint: null,
    traces: FIXTURE_DETAILS.slice(0, n).map((d) => d.summary),
    total: n,
  },
});

const SETUPS: ReadonlyArray<SetupState | null> = [
  null,
  { kind: "loading" },
  { kind: "failed", error: ERROR },
  { kind: "empty", endpoint: null },
  { kind: "reconnecting", host: "Vega Studio" },
  { kind: "offline", host: "Vega Studio" },
  { kind: "needsAttention", host: "Vega Studio" },
  { kind: "unavailable", code: "E-PORT", message: "in use", owner: null },
];

const DOMAINS = {
  setup: SETUPS,
  self: [false, true],
  probe: [{ status: "loading" }, listed(0), listed(1), { status: "failed", error: ERROR }],
  traceId: [null, "4f1c0e5b"],
  spanId: [null, "b30e4d1a"],
  profile: [null, "main", "docked"],
  view: ["waterfall", "table", "map"],
} satisfies { readonly [K in keyof WorkbenchInput]: ReadonlyArray<WorkbenchInput[K]> };

/** States that say nothing of the checkout's traces: an open trace outranks them. */
const UNKNOWN = ["failed", "loading", "reconnecting", "offline", "needsAttention"];

/** Setup has the main panel: the checkout scope, and no open trace to give way to. */
const setupHolds = (input: WorkbenchInput) =>
  !input.self &&
  input.setup !== null &&
  !(input.traceId !== null && UNKNOWN.includes(input.setup.kind));

const traceOf = (input: WorkbenchInput) => {
  const view = workbenchOf(input);

  return WorkbenchView.$is("Trace")(view) ? view : null;
};

test("setup shows exactly when it holds the panel and no Profile is open", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = workbenchOf(input);

    expect(WorkbenchView.$is("Setup")(view)).toBe(setupHolds(input) && input.profile === null);
    expect(WorkbenchView.$is("ProfileOverSetup")(view)).toBe(
      setupHolds(input) && input.profile !== null
    );
  });
});

test("the trace is hidden exactly when the Profile owns the main area, and the Profile shows once", () => {
  forEveryCombination(DOMAINS, (input) => {
    const trace = traceOf(input);

    if (trace === null) return;

    expect(trace.hidden).toBe(input.profile === "main");
    expect(trace.profile).toBe(input.profile);
  });
});

test("⌘L adds a span exactly when the span panel shows it selected", () => {
  forEveryCombination(DOMAINS, (input) => {
    const trace = traceOf(input);

    if (trace === null) return;

    expect(trace.spanPanel).toBe(input.view !== "map");
    expect(trace.span).toBe(trace.spanPanel ? input.spanId : null);
  });
});

test("with no trace open, 'none yet' shows exactly when the probe found none, in its scope's words", () => {
  forEveryCombination(DOMAINS, (input) => {
    const trace = traceOf(input);

    if (trace === null) return;
    const empty = input.probe.status === "ready" && input.probe.value.traces.length === 0;

    expect(NoTraceView.$is("NoneYet")(trace.none)).toBe(empty);
    expect(NoTraceView.$is("Reading")(trace.none)).toBe(input.probe.status === "loading");
    expect(NoTraceView.$is("Failed")(trace.none)).toBe(input.probe.status === "failed");
    expect(NoTraceView.$is("NotOpen")(trace.none)).toBe(
      input.probe.status === "ready" && input.probe.value.traces.length > 0
    );

    if (NoTraceView.$is("NoneYet")(trace.none)) expect(trace.none.self).toBe(input.self);
  });
});
