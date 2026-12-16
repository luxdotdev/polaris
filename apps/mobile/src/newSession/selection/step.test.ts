import { describe, expect, test } from "bun:test";
import {
  HarnessAvailability,
  type HarnessStatus,
  HostHarnesses,
  Model,
  ModelId,
  type ReasoningEffort,
} from "@polaris/protocol";
import {
  emptySelection,
  harnessOn,
  type HostFacts,
  loadOn,
  modelOn,
  requestsOf,
  type Selection,
  type SelectionEvent,
  step,
} from "./index.ts";

const model = (
  id: string,
  name: string,
  isDefault = false,
  efforts: ReadonlyArray<ReasoningEffort> = [],
  defaultEffort: ReasoningEffort | null = null
) =>
  Model.make({
    id: ModelId.make(id),
    name,
    description: null,
    efforts: [...efforts],
    defaultEffort,
    isDefault,
  });

const OPUS = model("opus", "Opus 5.5", true);

const SONNET = model("sonnet", "Sonnet 5.5");

/** Takes low, medium and high, and runs on high unless told. */
const DEEP = model("deep", "Deep 1", false, ["low", "medium", "high"], "high");

/** Takes low and medium only, and names no default. */
const QUICK = model("quick", "Quick 1", false, ["low", "medium"]);

const report = (statuses: Readonly<Record<string, HarnessStatus>>) =>
  HostHarnesses.make({
    harnesses: Object.entries(statuses).map(([harness, status]) =>
      HarnessAvailability.make({
        harness,
        status,
        version: "2.1.4",
        minVersion: "2.1.0",
        olderThanTested: null,
        signInKind: null,
        detail: null,
        signInArgv: null,
      })
    ),
    checkedAt: "2026-12-15T09:00:00Z",
  });

const READY = report({ claude: "ready", codex: "ready" });

/** A Host whose last Claude Code session ran Sonnet. */
const facts = (hostId: string, connected = true): HostFacts => ({
  hostId,
  hostName: hostId,
  connected,
  lastUsed: new Map([["claude", "2026-12-14T09:00:00Z"]]),
  lastModel: new Map([["claude", "sonnet"]]),
});

/** Runs events through `step`; `cached` is what another screen was last listed. */
const after = (
  events: ReadonlyArray<SelectionEvent>,
  from: Selection = emptySelection(),
  cached: ReadonlyArray<Model> = []
) => events.reduce((state, event) => step(state, event, { cached: () => cached }), from);

const on = (hostId: string, connected = true): SelectionEvent => ({
  type: "host",
  host: facts(hostId, connected),
});

/** The asks in flight, as "a", "a fresh" or "a/claude". */
const asks = (state: Selection) =>
  requestsOf(state).map((r) =>
    r.kind === "models" ? `${r.hostId}/${r.harness}` : `${r.hostId}${r.refresh ? " fresh" : ""}`
  );

const probeOf = (state: Selection, hostId: string) =>
  requestsOf(state).find((r) => r.kind === "availability" && r.hostId === hostId)?.id ?? -1;

const askOf = (state: Selection, hostId: string, harness: string) =>
  requestsOf(state).find((r) => r.kind === "models" && r.hostId === hostId && r.harness === harness)
    ?.id ?? -1;

/** Host `a`, with its report in and both Harnesses' Models asked for. */
const reported = (cached: ReadonlyArray<Model> = []) => {
  const asked = after([on("a")]);

  return after(
    [{ type: "report", hostId: "a", probe: probeOf(asked, "a"), report: READY }],
    asked,
    cached
  );
};

const listedOpusAndSonnet = (state: Selection): SelectionEvent => ({
  type: "listed",
  hostId: "a",
  harness: "claude",
  request: askOf(state, "a", "claude"),
  models: [OPUS, SONNET],
});

describe("probes", () => {
  test("only the latest probe's answer is taken", () => {
    const first = after([on("a")]);
    const again = after([{ type: "refresh", hostId: "a" }], first);

    const late = after(
      [{ type: "report", hostId: "a", probe: probeOf(first, "a"), report: READY }],
      again
    );

    expect([asks(again), late === again]).toEqual([["a fresh"], true]);

    const answered = after(
      [{ type: "report", hostId: "a", probe: probeOf(again, "a"), report: READY }],
      again
    );

    expect([loadOn(answered, "a").kind, harnessOn(answered, "a")]).toEqual(["loaded", "claude"]);
  });

  test("Check again tapped while the Host is away goes with that Host's next probe and no other", () => {
    const away = after([on("a", false), { type: "refresh", hostId: "a" }]);
    const elsewhere = after([on("b")], away);
    const back = after([on("a")], elsewhere);
    const reconnected = after([on("a", false), on("a")], back);

    expect([asks(away), asks(elsewhere), asks(back), asks(reconnected)]).toEqual([
      [],
      ["b"],
      ["a fresh", "b"],
      ["a", "b"],
    ]);
  });

  test("another Host's late report stays that Host's", () => {
    const a = reported();
    const toB = after([on("b")], a);
    const backOnA = after([on("a")], toB);

    const late = after(
      [
        {
          type: "report",
          hostId: "b",
          probe: probeOf(toB, "b"),
          report: report({ codex: "ready" }),
        },
      ],
      backOnA
    );

    expect([loadOn(late, "a").kind, harnessOn(late, "a"), harnessOn(late, "b")]).toEqual([
      "loading",
      null,
      "codex",
    ]);
  });

  test("a report that arrives after the Host dropped is not taken", () => {
    const asked = after([on("a")]);
    const dropped = after([on("a", false)], asked);

    const late = after(
      [{ type: "report", hostId: "a", probe: probeOf(asked, "a"), report: READY }],
      dropped
    );

    expect([late === dropped, loadOn(late, "a").kind]).toEqual([true, "loading"]);
  });
});

describe("Model listings", () => {
  test("the same feed again changes nothing and asks nothing", () => {
    const state = reported();

    expect([asks(state), after([on("a"), on("a")], state) === state]).toEqual([
      ["a/claude", "a/codex"],
      true,
    ]);
  });

  test("a failed listing is asked again by the next probe; a listed one is not", () => {
    const state = reported();

    const settled = after(
      [
        listedOpusAndSonnet(state),
        {
          type: "listing-failed",
          hostId: "a",
          harness: "codex",
          request: askOf(state, "a", "codex"),
        },
      ],
      state
    );

    const again = after([on("a", false), on("a")], settled);

    const answered = after(
      [{ type: "report", hostId: "a", probe: probeOf(again, "a"), report: READY }],
      again
    );

    expect([modelOn(settled, "a", "codex").status, asks(settled), asks(answered)]).toEqual([
      "failed",
      [],
      ["a/codex"],
    ]);
  });

  test("a replaced Host API retries a failed check and failed listings, and nothing that answered", () => {
    const asked = after([on("a")]);

    const failed = after(
      [{ type: "report-failed", hostId: "a", probe: probeOf(asked, "a"), message: "timed out" }],
      asked
    );

    const state = reported();

    const half = after(
      [
        listedOpusAndSonnet(state),
        {
          type: "listing-failed",
          hostId: "a",
          harness: "codex",
          request: askOf(state, "a", "codex"),
        },
      ],
      state
    );

    expect([asks(after([{ type: "api" }], failed)), asks(after([{ type: "api" }], half))]).toEqual([
      ["a"],
      ["a/codex"],
    ]);
  });

  test("a drop retires the Models asks in flight: the reconnect asks again, and the old answers change nothing", () => {
    const state = reported();
    const old = { claude: askOf(state, "a", "claude"), codex: askOf(state, "a", "codex") };
    const dropped = after([on("a", false)], state);
    const back = after([on("a")], dropped);

    const again = after(
      [{ type: "report", hostId: "a", probe: probeOf(back, "a"), report: READY }],
      back
    );

    const late = after(
      [
        { type: "listed", hostId: "a", harness: "codex", request: old.codex, models: [OPUS] },
        { type: "listing-failed", hostId: "a", harness: "claude", request: old.claude },
      ],
      again
    );

    expect([
      asks(dropped),
      asks(again),
      askOf(again, "a", "codex") === old.codex,
      late === again,
    ]).toEqual([[], ["a/claude", "a/codex"], false, true]);
  });

  test("a replaced Host API asks again for the Models the old one left pending", () => {
    const state = reported();
    const old = askOf(state, "a", "codex");
    const swapped = after([{ type: "api" }], state);

    const late = after(
      [{ type: "listing-failed", hostId: "a", harness: "codex", request: old }],
      swapped
    );

    expect([asks(swapped), askOf(swapped, "a", "codex") === old, late === swapped]).toEqual([
      ["a/claude", "a/codex"],
      false,
      true,
    ]);
  });

  test("an answer that comes after the screen left its Host is not taken, and is asked for on return", () => {
    const state = reported();
    const old = askOf(state, "a", "claude");

    const away = after(
      [
        on("b"),
        { type: "listed", hostId: "a", harness: "claude", request: old, models: [OPUS] },
        on("a"),
      ],
      state
    );

    const back = after(
      [{ type: "report", hostId: "a", probe: probeOf(away, "a"), report: READY }],
      away
    );

    expect([modelOn(away, "a", "claude").status, asks(back)]).toEqual([
      "unknown",
      ["b", "a/claude", "a/codex"],
    ]);
  });

  test("an answer to an ask that was since replaced is dropped", () => {
    const state = reported();
    const stale = askOf(state, "a", "codex");

    const retried = after(
      [{ type: "listing-failed", hostId: "a", harness: "codex", request: stale }, { type: "api" }],
      state
    );

    const late = after(
      [{ type: "listed", hostId: "a", harness: "codex", request: stale, models: [OPUS] }],
      retried
    );

    expect([late === retried, modelOn(late, "a", "codex").status]).toEqual([true, "pending"]);
  });
});

describe("the Model a Harness starts on", () => {
  const view = (state: Selection) => {
    const { status, command, awaiting, sheet } = modelOn(state, "a", "claude");

    return [status, command.model, awaiting, sheet.label, sheet.model?.id ?? null];
  };

  test("unanswered, with a last-used Model not yet listed: Send waits and no row is checked", () => {
    expect(view(reported([OPUS]))).toEqual(["pending", null, true, "Checking models…", null]);
  });

  test("unanswered, with the last-used Model among those listed before: it is shown and sent", () => {
    expect(view(reported([OPUS, SONNET]))).toEqual([
      "pending",
      "sonnet",
      false,
      "Sonnet 5.5",
      "sonnet",
    ]);
  });

  test("a row picked while unanswered is the Model, and stays it once the Harness answers", () => {
    const state = reported([OPUS]);

    const picked = after(
      [{ type: "pick", hostId: "a", harness: "claude", model: OPUS, effort: null }],
      state
    );

    expect([view(picked), view(after([listedOpusAndSonnet(picked)], picked))]).toEqual([
      ["pending", "opus", false, "Opus 5.5", "opus"],
      ["listed", "opus", false, "Opus 5.5", "opus"],
    ]);
  });

  test("answered: the last-used Model when listed, and the pick, the default included, over it", () => {
    const state = reported();
    const listed = after([listedOpusAndSonnet(state)], state);

    const defaulted = after(
      [{ type: "pick", hostId: "a", harness: "claude", model: null, effort: null }],
      listed
    );

    expect([view(listed), view(defaulted)]).toEqual([
      ["listed", "sonnet", false, "Sonnet 5.5", "sonnet"],
      ["listed", "opus", false, "Opus 5.5", "opus"],
    ]);
  });

  test("a Harness that lists none, or couldn't, starts on its default", () => {
    const state = reported();
    const request = askOf(state, "a", "claude");

    const none = after(
      [{ type: "listed", hostId: "a", harness: "claude", request, models: [] }],
      state
    );

    const failed = after(
      [{ type: "listing-failed", hostId: "a", harness: "claude", request }],
      state
    );

    expect([view(none), view(failed)]).toEqual([
      ["unlisted", null, false, "Default", null],
      ["failed", null, false, "Default", null],
    ]);
  });
});

describe("the Model and effort shown are the ones Send carries", () => {
  const pick = (picked: Model | null, effort: ReasoningEffort | null): SelectionEvent => ({
    type: "pick",
    hostId: "a",
    harness: "claude",
    model: picked,
    effort,
  });

  /** Host `a` with no session behind it, so nothing but the listing says what it starts on. */
  const unused = (cached: ReadonlyArray<Model>) => {
    const asked = after([{ type: "host", host: { ...facts("a"), lastModel: new Map() } }]);

    return after(
      [{ type: "report", hostId: "a", probe: probeOf(asked, "a"), report: READY }],
      asked,
      cached
    );
  };

  const shown = (state: Selection) => {
    const { command, sheet } = modelOn(state, "a", "claude");

    return [command.model, sheet.label, sheet.model?.id ?? null];
  };

  test("until this Host lists its Models, an earlier listing's default is neither named nor checked", () => {
    const state = unused([OPUS, SONNET]);
    const request = askOf(state, "a", "claude");

    const failed = after(
      [{ type: "listing-failed", hostId: "a", harness: "claude", request }],
      state
    );

    const listed = after(
      [{ type: "listed", hostId: "a", harness: "claude", request, models: [SONNET, OPUS] }],
      state
    );

    expect([shown(state), shown(failed), shown(listed)]).toEqual([
      [null, "Default", null],
      [null, "Default", null],
      ["opus", "Opus 5.5", "opus"],
    ]);
  });

  const answered = () => {
    const state = unused([]);

    return after(
      [
        {
          type: "listed",
          hostId: "a",
          harness: "claude",
          request: askOf(state, "a", "claude"),
          models: [DEEP, QUICK],
        },
      ],
      state
    );
  };

  test("an unsupported effort is dropped; switching back uses the confirmed default", () => {
    const state = after([pick(DEEP, "high"), pick(QUICK, "high")], answered());
    const carried = modelOn(state, "a", "claude").command.effort;

    expect([
      carried,
      modelOn(after([pick(DEEP, carried)], state), "a", "claude").command.effort,
    ]).toEqual([null, "high"]);
  });

  test("with no effort picked a Model carries its own; the Harness's default Model carries none", () => {
    const state = answered();

    expect([
      modelOn(after([pick(DEEP, null)], state), "a", "claude").command.effort,
      modelOn(after([pick(null, "high")], state), "a", "claude").command.effort,
    ]).toEqual(["high", null]);
  });

  test("a picked row is the Model of that id as the Host lists it now, efforts included", () => {
    const state = after([pick(DEEP, "high")], unused([DEEP]));
    const narrowed = model("deep", "Deep 1", false, ["low"], "low");

    const listed = after(
      [
        {
          type: "listed",
          hostId: "a",
          harness: "claude",
          request: askOf(state, "a", "claude"),
          models: [narrowed],
        },
      ],
      state
    );

    expect(modelOn(listed, "a", "claude").command.effort).toBe("low");
  });
});

describe("the Harness", () => {
  /** A newer Codex session lands in the feed, then the Host drops and answers the same report. */
  const newerCodexThenReconnect = (state: Selection) => {
    const fed: HostFacts = {
      ...facts("a"),
      lastUsed: new Map([
        ["claude", "2026-12-14T09:00:00Z"],
        ["codex", "2026-12-15T10:00:00Z"],
      ]),
    };

    const again = after(
      [
        { type: "host", host: fed },
        { type: "host", host: { ...fed, connected: false } },
        { type: "host", host: fed },
      ],
      state
    );

    return after(
      [{ type: "report", hostId: "a", probe: probeOf(again, "a"), report: READY }],
      again
    );
  };

  test("a Model or effort picked on the default Harness holds it; untouched, the report's default moves", () => {
    const state = reported();

    const picked = after(
      [{ type: "pick", hostId: "a", harness: "claude", model: null, effort: "high" }],
      state
    );

    expect([
      harnessOn(newerCodexThenReconnect(state), "a"),
      harnessOn(newerCodexThenReconnect(picked), "a"),
    ]).toEqual(["codex", "claude"]);
  });

  test("a pick lands on the Harness it was shown on, whichever is chosen by then", () => {
    const state = after([{ type: "harness", hostId: "a", harness: "codex" }], reported());

    const picked = after(
      [{ type: "pick", hostId: "a", harness: "claude", model: OPUS, effort: null }],
      state
    );

    expect([
      modelOn(picked, "a", "claude").command.model,
      modelOn(picked, "a", "codex").command.model,
    ]).toEqual([ModelId.make("opus"), null]);
  });

  test("the Harness the screen was opened on applies on its first Host only", () => {
    const opened = after([on("a")], emptySelection("codex"));

    const a = after(
      [{ type: "report", hostId: "a", probe: probeOf(opened, "a"), report: READY }],
      opened
    );

    const toB = after([on("b")], a);

    const b = after(
      [{ type: "report", hostId: "b", probe: probeOf(toB, "b"), report: READY }],
      toB
    );

    expect([harnessOn(a, "a"), harnessOn(b, "b")]).toEqual(["codex", "claude"]);
  });
});
