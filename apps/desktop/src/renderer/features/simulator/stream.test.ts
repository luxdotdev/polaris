/** The connection's lifecycle machine (14-10): a rule for every event in every reachable state. */
import { walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import {
  isStreamEmitted,
  phaseOf,
  RETRY_MS,
  type StreamEmitted,
  type StreamEvent,
  streamMachine,
  type StreamSnapshot,
} from "./stream.ts";

const OPEN = new Set<unknown>(["connecting", "live", "reopening"]);

/** Every event, from the snapshot's current open and from the one before it. */
const eventsIn = (s: StreamSnapshot): ReadonlyArray<StreamEvent> => {
  // Past six opens every rule has been seen; the bound keeps the walk finite.
  if (s.context.generation > 7) return [];

  const fenced = [s.context.generation, s.context.generation - 1].flatMap(
    (generation): StreamEvent[] => [
      { type: "frame", generation },
      { type: "drop", generation, detail: "The video stream ended." },
      { type: "unsupported", generation, detail: "This Mac can't decode avc1." },
      { type: "admitted", generation },
      { type: "config", generation, inputUnavailable: true, orientation: "landscape_left" },
      { type: "config", generation, inputUnavailable: false, orientation: "portrait" },
      { type: "liveness", generation, stalled: true },
      { type: "liveness", generation, stalled: false },
    ]
  );

  return [
    { type: "start", format: "avcc", fallback: true },
    { type: "start", format: "avcc", fallback: false },
    { type: "start", format: "annexb", fallback: false },
    ...fenced,
    { type: "retry" },
    { type: "reconnect" },
    { type: "dispose" },
  ];
};

const walk = walkMachine(streamMachine, { events: [], eventsIn });

type Actions = (typeof walk.edges)[number]["actions"];

const emitted = (actions: Actions): ReadonlyArray<StreamEmitted> =>
  actions.flatMap((a) => (a.kind === "emit" ? [a.event].filter(isStreamEmitted) : []));

const types = (actions: Actions) => emitted(actions).map((e) => e.type);

const fencedOf = (event: StreamEvent) => ("generation" in event ? event.generation : null);

test("the walk reaches every state, failed and disposed included", () => {
  const values = new Set(walk.states.map((s) => String(s.value)));

  expect([...values].toSorted()).toEqual(
    ["connecting", "disposed", "failed", "idle", "live", "reopening", "waiting"].toSorted()
  );
});

test("input reads as stalled only while live", () => {
  for (const s of walk.states) if (s.context.stalled) expect(s.value).toBe("live");
});

test("current liveness sets and clears stalled while live, and leaves it clear anywhere else", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "liveness" || event.generation !== state.context.generation) continue;

    if (state.value === "live") expect(nextState.context.stalled).toBe(event.stalled);
    else expect(nextState.context.stalled).toBe(false);
  }
});

test("every effect the machine emits is one the connection runs", () => {
  for (const { actions } of walk.edges)
    for (const a of actions) if (a.kind === "emit") expect(isStreamEmitted(a.event)).toBe(true);
});

test("a callback from any open but the current one changes nothing and runs nothing", () => {
  for (const { state, event, nextState, actions } of walk.edges) {
    const generation = fencedOf(event);

    if (generation === null || generation === state.context.generation) continue;
    expect(nextState).toBe(state);
    expect(types(actions)).toEqual([]);
  }
});

test("nothing opens over an open stream: what's open is torn down first", () => {
  for (const { state, nextState, actions } of walk.edges) {
    const effects = types(actions);
    const opens = effects.indexOf("open");
    const leaves = !OPEN.has(nextState.value) || opens !== -1;

    if (OPEN.has(state.value) && leaves) {
      expect(effects).toContain("teardown");

      if (opens !== -1) expect(effects.indexOf("teardown")).toBeLessThan(opens);
    }

    expect(effects.filter((e) => e === "open").length).toBeLessThanOrEqual(1);
  }
});

test("each open is a new generation, and only an open moves it", () => {
  for (const { state, nextState, actions } of walk.edges) {
    const open = emitted(actions).find((e) => e.type === "open");
    const moved = nextState.context.generation !== state.context.generation;

    expect(moved).toBe(open !== undefined);

    if (open?.type === "open") {
      expect(open.generation).toBe(state.context.generation + 1);
      expect(open.format).toBe(nextState.context.format);
    }
  }
});

test("a retry is pending exactly while waiting: scheduled on the way in, cancelled on any other way out", () => {
  for (const { state, event, nextState, actions } of walk.edges) {
    const effects = types(actions);
    const entering = state.value !== "waiting" && nextState.value === "waiting";

    const leftEarly =
      state.value === "waiting" && nextState.value !== "waiting" && event.type !== "retry";

    expect(effects.includes("schedule")).toBe(entering);

    if (leftEarly) expect(effects).toContain("cancelRetry");
  }
});

test("each drop spends one retry, and the stream fails only once all of them are spent", () => {
  for (const { state, nextState } of walk.edges) {
    if (nextState.value === "waiting" && state.value !== "waiting")
      expect(nextState.context.attempt).toBe(state.context.attempt + 1);

    if (nextState.value === "failed" && state.value !== "failed")
      expect(state.context.attempt).toBe(RETRY_MS.length);
  }
});

test("a current frame makes the stream live and starts its retries over", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "frame" || !OPEN.has(state.value)) continue;

    if (event.generation !== state.context.generation) continue;
    expect(nextState.value).toBe("live");
    expect(nextState.context.attempt).toBe(0);
    expect(nextState.context.detail).toBeNull();
  }
});

test("input is flushed once per open, when it's admitted", () => {
  for (const { state, nextState, actions } of walk.edges) {
    const flushed = types(actions).includes("flush");

    expect(flushed).toBe(!state.context.admitted && nextState.context.admitted);
  }
});

test("a current unsupported decoder falls back to MJPEG exactly on a local iOS AVCC stream", () => {
  for (const { state, event, nextState, actions } of walk.edges) {
    if (event.type !== "unsupported" || !OPEN.has(state.value)) continue;

    if (event.generation !== state.context.generation) continue;

    if (state.context.fallback && state.context.format === "avcc") {
      expect(nextState.context.format).toBe("mjpeg");
      expect(types(actions)).toEqual(["teardown", "open"]);
      expect(OPEN.has(nextState.value) && nextState.value !== "live").toBe(true);
    } else {
      expect(nextState.context.format).toBe(state.context.format);
      expect(["waiting", "failed"]).toContain(String(nextState.value));
    }
  }
});

test("reconnect opens afresh from every state but idle and disposed, and is ignored there", () => {
  for (const { state, event, nextState, actions } of walk.edges) {
    if (event.type !== "reconnect") continue;

    if (state.value === "idle" || state.value === "disposed") {
      expect(nextState).toBe(state);
      continue;
    }

    expect(nextState.value).toBe("connecting");
    expect(nextState.context).toMatchObject({ attempt: 0, detail: null });
    expect(nextState.context.generation).toBe(state.context.generation + 1);
    expect(types(actions)).toEqual(["cancelRetry", "teardown", "open"]);
  }

  const from = new Set(
    walk.edges.filter((e) => e.event.type === "reconnect").map((e) => String(e.state.value))
  );

  expect([...from].toSorted()).toEqual(
    ["connecting", "disposed", "failed", "idle", "live", "reopening", "waiting"].toSorted()
  );
});

test("each retry waits its step of the backoff", () => {
  for (const { state, actions } of walk.edges) {
    const scheduled = emitted(actions).find((e) => e.type === "schedule");

    if (scheduled?.type === "schedule")
      expect(scheduled.wait).toBe(RETRY_MS[state.context.attempt]!);
  }
});

test("only a local iOS stream falls back to MJPEG, and only from AVCC", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (nextState.context.format === state.context.format || state.value === "idle") continue;
    expect([event.type, state.context.fallback, state.context.format]).toEqual([
      "unsupported",
      true,
      "avcc",
    ]);
  }
});

test("disposed hears nothing, and every phase the view hears is one of four", () => {
  for (const { state, nextState } of walk.edges)
    if (state.value === "disposed") expect(nextState).toBe(state);

  const phases = new Set(walk.states.map((s) => phaseOf(s.value)));

  expect([...phases].toSorted()).toEqual(["connecting", "failed", "live", "reconnecting"]);
});
