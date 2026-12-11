/** Probing a Service (06-8): the view over every input, and every step of the probe machine. */
import type { ExposureRoute } from "@polaris/protocol";
import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { Option } from "effect";
import { isQueued, probeMachine, probeViewOf, ProbeView } from "./probe.ts";
import { routeKey } from "./routes.ts";

const DOMAINS = {
  probe: ["idle", "probing", "refused"] as const,
  away: [false, true],
  current: [false, true],
  hasOrigin: [false, true],
  hasRoutes: [false, true],
};

const viewOf = (input: {
  readonly probe: "idle" | "probing" | "refused";
  readonly away: boolean;
  readonly current: boolean;
  readonly hasOrigin: boolean;
  readonly hasRoutes: boolean;
}) =>
  probeViewOf({
    ...input,
    context: {
      attempt: 1,
      before: {},
      error: input.probe === "refused" ? "the origin refused" : null,
    },
  });

test("probing shows exactly when a probe is out where the panel stands and it can be probed", () => {
  forEveryCombination(DOMAINS, (input) => {
    const can = input.hasRoutes && !input.away && input.current && input.hasOrigin;

    expect(ProbeView.$is("Probing")(viewOf(input))).toBe(input.probe === "probing" && can);
  });
});

test("a refusal shows exactly when the last probe here was refused and a probe could run again", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = viewOf(input);
    const refusal = ProbeView.$is("Ready")(view) ? Option.getOrNull(view.refusal) : null;
    const can = input.hasRoutes && !input.away && input.current && input.hasOrigin;

    expect(refusal !== null).toBe(input.probe === "refused" && can);
  });
});

const route = (method: string, at: number | null): ExposureRoute => ({
  method,
  path: "/invoices/:id/pdf",
  signIn: "unclear",
  reason: "",
  handler: { file: "a.ts", line: 1 },
  probe: at === null ? null : { outcome: "open", status: 200, url: "http://x", sendId: null, at },
});

test("a read route is queued exactly while the probe is out and its answer is the one from before", () => {
  forEveryCombination(
    {
      probing: [false, true],
      method: ["GET", "POST"],
      before: [null, 1],
      now: [null, 1, 2],
    },
    ({ probing, method, before, now }) => {
      const r = route(method, now);

      const view = probing
        ? ProbeView.Probing({ before: { [routeKey(r)]: before } })
        : ProbeView.Ready({ refusal: Option.none() });

      expect(isQueued(view, r)).toBe(probing && method === "GET" && now === before);
    }
  );
});

const EVENTS = [
  { type: "probe", attempt: 1, before: {} },
  { type: "probe", attempt: 2, before: {} },
  { type: "answer", attempt: 1 },
  { type: "answer", attempt: 2 },
  { type: "refuse", attempt: 1, message: "refused" },
  { type: "refuse", attempt: 2, message: "refused" },
] as const;

test("only the probe out answers it, and a second probe never starts while one is out", () => {
  const walk = walkMachine(probeMachine, { events: EVENTS });

  expect([...new Set(walk.states.map((s) => s.value))].toSorted()).toEqual([
    "idle",
    "probing",
    "refused",
  ]);

  for (const { state, event, nextState } of walk.edges) {
    if (state.value === "probing" && event.type === "probe") expect(nextState).toBe(state);

    if (event.type !== "probe" && event.attempt !== state.context.attempt)
      expect(nextState).toBe(state);

    if (nextState.value === "refused") expect(nextState.context.error).toBe("refused");

    if (nextState.value === "probing") expect(nextState.context.error).toBeNull();
  }
});

/** The reasons in the order the header gives them. */
const firstOff = (input: {
  readonly away: boolean;
  readonly current: boolean;
  readonly hasOrigin: boolean;
  readonly hasRoutes: boolean;
}) => {
  if (!input.hasRoutes) return "no-routes";

  if (input.away) return "away";

  if (!input.current) return "switching";

  return input.hasOrigin ? null : "no-origin";
};

test("probing off says the first reason that holds: no routes, away, switching, no origin", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = viewOf(input);
    const reason = ProbeView.$is("Off")(view) ? view.reason : null;

    expect(reason).toBe(firstOff(input));
  });
});

test("a probe that settles clears what the rows were waiting on", () => {
  const before = { "GET /invoices": 1 };

  const walk = walkMachine(probeMachine, {
    events: EVENTS.map((e) => (e.type === "probe" ? { ...e, before } : e)),
  });

  for (const { state, event, nextState } of walk.edges)
    if (state.value === "probing" && event.type !== "probe" && nextState !== state)
      expect(nextState.context.before).toEqual({});
});
