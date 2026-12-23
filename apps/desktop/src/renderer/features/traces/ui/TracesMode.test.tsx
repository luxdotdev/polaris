/**
 * ⌘5 Traces mode end to end on a scripted TracesApi. Each "finding n" test is RT3's repro of that
 * finding in docs/reviews/2026-10-31-traces-RT3.md; each failed before TF3's fix.
 */
import {
  SessionId,
  type TraceDetail,
  type TraceFilter,
  type TracesSnapshot,
  TurnId,
  TraceAvailability,
} from "@polaris/protocol";
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { turnTraces } from "../output/model.ts";
import { TracesOutput } from "../output/TracesOutput.tsx";
import { useTurnTraces } from "../output/useTurnTraces.ts";
import { TraceList } from "./sidebar/TraceList.tsx";
import { afterEach, expect, test } from "bun:test";
import type { TracesSessionKey } from "../model/session.ts";
import { selectProfile, setProfileMaximized } from "../model/profile/store.ts";
import { setMainView } from "../model/mainView.ts";
import { dismissToast } from "@polaris/ui";
import { drained } from "../../session/drain.testing.ts";
import { onDraftChange, updateDraft } from "../../session/state.ts";
import type { TracesApi } from "../data/api.ts";
import { LEDGER_PROFILE, RECORDING_PROFILE, TRUNCATED_PROFILE } from "../preview/profiles.ts";
import { selectSpan, selectTrace } from "../model/store.ts";
import { fixtureTracesApi } from "../preview/fixtureApi.ts";
import { BIG_TRACE, ERROR_TRACE, FIXTURE_DETAILS } from "../preview/fixtures.ts";
import { AT, host, mountTraces, providers, scripted, useLayout } from "./mode.testing.tsx";

useLayout();

afterEach(() => {
  cleanup();
  act(() => {
    selectTrace(AT, null);
    selectProfile(AT, null);
    setProfileMaximized(AT, false);
    setMainView(AT, "waterfall");
    updateDraft(AT.hostKey, AT.sessionId, () => "");
    dismissToast();
  });
});

const listening = (details: ReadonlyArray<TraceDetail>): TracesSnapshot => ({
  availability: TraceAvailability.cases.Listening.make({}),
  userExported: false,
  endpoint: null,
  traces: details.map((d) => d.summary),
  total: details.length,
});

const detailOf = (id: string) => {
  const found = FIXTURE_DETAILS.find((d) => d.summary.id === id);

  if (found === undefined) throw new Error(`No fixture ${id}`);

  return found;
};

test("finding 1: after the connection drops and comes back, ⌘5 watches again", async () => {
  const fake = scripted(() => FIXTURE_DETAILS);

  fake.publish(() => listening(FIXTURE_DETAILS));
  const { store } = mountTraces(fake.api);

  await screen.findAllByTestId("traces-row");

  // The main process ends traces.watch when the connection drops (main/ipc/traces.ts).
  fake.dropAll({ code: "Disconnected", message: "The connection to Vega Studio closed" });
  act(() => store.setState({ hosts: [host("reconnecting", 1)] }));
  act(() => store.setState({ hosts: [host("connected", 2)] }));

  expect(fake.watches.filter((w) => !w.closed).length).toBeGreaterThan(0);
  expect(screen.queryByTestId("traces-setup-failed")).toBeNull();
  expect(screen.queryByTestId("traces-sidebar-quiet")?.textContent ?? "").not.toContain(
    "connection"
  );
});

test("finding 1: a watch that ends cleanly on a drop is reopened, so new traces show", async () => {
  const fake = scripted(() => FIXTURE_DETAILS);
  const [first, ...rest] = FIXTURE_DETAILS;

  if (first === undefined) throw new Error("No fixtures");
  fake.publish(() => listening(rest));
  const { store } = mountTraces(fake.api);

  await screen.findAllByTestId("traces-row");
  fake.dropAll(null);
  act(() => store.setState({ hosts: [host("reconnecting", 1)] }));
  act(() => store.setState({ hosts: [host("connected", 2)] }));
  // A trace that arrives after the reconnect.
  fake.publish(() => listening(FIXTURE_DETAILS));

  await act(drained);

  expect(
    document.querySelector(`[data-testid="traces-row"][data-trace="${first.summary.id}"]`)
  ).not.toBeNull();
});

test("finding 2: an open trace that is still receiving spans shows the new spans", async () => {
  const full = detailOf(ERROR_TRACE.id);

  const early: TraceDetail = {
    summary: { ...full.summary, spans: 3 },
    spans: full.spans.slice(0, 3),
  };

  let now: ReadonlyArray<TraceDetail> = [early];
  const fake = scripted(() => now);

  fake.publish(() => listening(now));
  mountTraces(fake.api);
  fireEvent.click(await screen.findByRole("button", { name: /^test overdue-totals/ }));
  expect((await screen.findByTestId("waterfall-ended")).textContent).toContain("3 spans");

  // The exporter's next batch: the summary the sidebar shows grows to 6 spans.
  now = [full];
  fake.publish(() => listening(now));

  await act(drained);

  expect(screen.getByTestId("waterfall-ended").textContent).toContain("6 spans");
});

test("finding 3: the receiver going Unavailable still lets the listed traces open", async () => {
  const fake = scripted(() => FIXTURE_DETAILS);

  fake.publish(() => ({
    ...listening(FIXTURE_DETAILS),
    availability: TraceAvailability.cases.Unavailable.make({
      code: "E-TRACE-PORT-IN-USE",
      message: "Port 4319 is in use",
      owner: "otelcol-contrib (pid 4127)",
    }),
  }));
  mountTraces(fake.api);
  fireEvent.click(await screen.findByRole("button", { name: /^POST \/invoices\/overdue, 840/ }));

  await act(drained);

  expect(screen.queryByTestId("waterfall")).not.toBeNull();
});

test("finding 5: exception frames in ⌘5's span panel open in the Editor", async () => {
  const fixtures = fixtureTracesApi();
  const fake = scripted(() => FIXTURE_DETAILS);

  fake.publish(() => listening(FIXTURE_DETAILS));
  act(() => {
    selectTrace(AT, ERROR_TRACE.id);
    selectSpan(AT, "3c5d7e9f1a2b4c6d");
  });
  mountTraces({ ...fake.api, span: fixtures.span });

  fireEvent.click(await screen.findByRole("tab", { name: /Events/ }));
  const exception = await screen.findByTestId("span-exception");
  const [own] = within(exception).getAllByTestId("span-frame");

  expect(own?.dataset.inProject).toBe("true");
  expect(within(own ?? exception).queryByTestId("file-link")).not.toBeNull();
});

test("finding 6: a ×214 repeat, once listed, can be folded again", async () => {
  const fake = scripted(() => FIXTURE_DETAILS);

  fake.publish(() => listening(FIXTURE_DETAILS));
  act(() => selectTrace(AT, BIG_TRACE.id));
  mountTraces(fake.api);

  const name = "List each of the 214 calls";
  const folds = await screen.findAllByRole("button", { name });

  fireEvent.click(folds[0] ?? document.body);
  expect(screen.queryAllByRole("button", { name }).length).toBeLessThan(folds.length);

  fireEvent.click(screen.getByRole("button", { name: "Fold the 214 calls" }));
  expect(screen.getAllByRole("button", { name })).toHaveLength(folds.length);
});

test("finding 8: another session's Turn 12 in the same checkout isn't this session's NOW", () => {
  const [mine, theirs] = FIXTURE_DETAILS.filter((d) => d.summary.turn?.number === 12);

  if (mine === undefined || theirs === undefined) throw new Error("No Turn 12 fixtures");

  const other = {
    ...theirs.summary,
    sessionId: SessionId.make("s-other-agent"),
    turn: { sessionId: SessionId.make("s-other-agent"), id: TurnId.make("t-other-12"), number: 12 },
  };

  mountTraces(
    scripted(() => []).api,
    <TraceList
      at={AT}
      traces={[mine.summary, other]}
      openId={null}
      latestTurn={12}
      onOpen={() => {}}
    />
  );

  const kickers = screen.getAllByText(/^TURN 12/).map((k) => k.textContent);

  expect(kickers.filter((k) => k?.includes("NOW"))).toHaveLength(1);
});

test("finding 9: Output's Traces tab counts an earlier Turn's traces after 200 newer ones", () => {
  const [old] = FIXTURE_DETAILS.filter((d) => d.summary.turn?.number === 10);

  if (old === undefined) throw new Error("No Turn 10 fixture");
  // A dev server between Turns: 200 health checks, all newer than Turn 10's trace.

  const newer = Array.from({ length: 200 }, (_, i) => ({
    ...old.summary,
    id: `${i.toString(16).padStart(8, "0")}${"f".repeat(24)}`,
    root: "GET /health",
    turn: null,
    startTimeUnixNano: (
      BigInt(old.summary.startTimeUnixNano) +
      BigInt(i + 1) * 1_000_000_000n
    ).toString(),
  }));

  const all = [...newer.toReversed(), old.summary];

  const api = {
    ...scripted(() => []).api,
    watch: (
      _at: TracesSessionKey,
      filter: TraceFilter | undefined,
      on: { next: (s: TracesSnapshot) => void }
    ) => {
      const matched = all.filter(
        (t) => filter?.turn === undefined || (t.turn !== null && t.turn.id === filter.turn)
      );

      on.next({
        ...listening([]),
        traces: matched.slice(0, filter?.limit ?? 50),
        total: matched.length,
      });

      return () => undefined;
    },
  };

  const { wrapper } = providers(api);

  const { result } = renderHook(
    () => useTurnTraces(AT.hostKey, AT.sessionId, [old.summary.turn?.id ?? ""]),
    { wrapper }
  );

  expect(result.current?.total ?? 0).toBe(1);
});

test("an unchanged snapshot doesn't read the open trace again, and a grown one reads it once", async () => {
  const full = detailOf(ERROR_TRACE.id);
  let now: ReadonlyArray<TraceDetail> = [full];
  const fake = scripted(() => now);

  fake.publish(() => listening(now));
  act(() => selectTrace(AT, ERROR_TRACE.id));
  mountTraces(fake.api);
  await screen.findByTestId("waterfall-ended");

  for (let i = 0; i < 5; i++) fake.publish(() => listening(now));
  expect(fake.gets).toEqual([ERROR_TRACE.id]);

  now = [{ ...full, summary: { ...full.summary, durationMs: full.summary.durationMs + 5 } }];
  fake.publish(() => listening(now));
  await act(drained);

  expect(fake.gets).toHaveLength(2);
});

test("finding 15: the status bar says where Polaris receives, without the endpoint's token", async () => {
  const fake = scripted(() => FIXTURE_DETAILS);

  fake.publish(() => ({
    ...listening(FIXTURE_DETAILS),
    endpoint: "http://127.0.0.1:4319/otlp/tok_fixture_overdue",
  }));
  mountTraces(fake.api);

  const line = await screen.findByTestId("traces-receiver");

  expect(line.textContent).toBe("Receiving on 127.0.0.1:4319");
  expect(screen.getByTestId("traces-status").textContent).not.toContain("tok_");
});

test("finding 3 and 15: an Unavailable receiver with traces moves to the status bar", async () => {
  const fake = scripted(() => FIXTURE_DETAILS);

  fake.publish(() => ({
    ...listening(FIXTURE_DETAILS),
    availability: TraceAvailability.cases.Unavailable.make({
      code: "E-TRACE-PORT-IN-USE",
      message: "Port 4319 is in use",
      owner: "otelcol-contrib (pid 4127)",
    }),
  }));
  mountTraces(fake.api);

  expect((await screen.findByTestId("traces-receiver")).textContent).toBe(
    "Not receiving · E-TRACE-PORT-IN-USE · in use by otelcol-contrib (pid 4127)"
  );
  expect(screen.queryByTestId("traces-setup-unavailable")).toBeNull();
});

test("finding 17: the treegrid names the selected row as its active descendant", async () => {
  const fake = scripted(() => FIXTURE_DETAILS);

  fake.publish(() => listening(FIXTURE_DETAILS));
  act(() => {
    selectTrace(AT, ERROR_TRACE.id);
    selectSpan(AT, "3c5d7e9f1a2b4c6d");
  });
  mountTraces(fake.api);

  const grid = await screen.findByRole("treegrid");
  const active = grid.getAttribute("aria-activedescendant");

  expect(active).not.toBeNull();
  expect(document.getElementById(active ?? "")?.dataset.span).toBe("3c5d7e9f1a2b4c6d");
});

test("finding 20: a partial trace reads one way in the trace bar and the waterfall", async () => {
  const fake = scripted(() => FIXTURE_DETAILS);
  const partial = FIXTURE_DETAILS.find((d) => d.summary.partial);

  if (partial === undefined) throw new Error("No partial fixture");
  fake.publish(() => listening(FIXTURE_DETAILS));
  act(() => selectTrace(AT, partial.summary.id));
  mountTraces(fake.api);

  const bar = (await screen.findByTestId("trace-bar-partial")).textContent ?? "";
  const foot = (await screen.findByTestId("waterfall-partial")).textContent ?? "";

  expect(bar.trim()).toBe(foot.trim());
});

test("finding 22: holding Down in the sidebar opens only the row it stops on", async () => {
  const fake = scripted(() => FIXTURE_DETAILS);

  fake.publish(() => listening(FIXTURE_DETAILS));
  mountTraces(fake.api);

  const [first, , , last] = await screen.findAllByTestId("traces-row");

  first?.focus();

  for (let i = 0; i < 3; i++)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "ArrowDown" });

  expect(document.activeElement).toBe(last ?? null);
  expect(fake.gets).toEqual([]);
  await waitFor(() => expect(fake.gets).toEqual([last?.dataset.trace ?? ""]), { timeout: 10_000 });
}, 60_000);

test("finding 18: Output reads the first five failing traces, the rest when asked", async () => {
  const failing = detailOf(ERROR_TRACE.id).summary;

  const many = Array.from({ length: 8 }, (_, i) => ({
    ...failing,
    id: `${i.toString(16).padStart(2, "0")}${failing.id.slice(2)}`,
  }));

  const fake = scripted(() => []);

  mountTraces(
    fake.api,
    <TracesOutput
      hostKey={AT.hostKey}
      sessionId={AT.sessionId}
      turnNumber={12}
      traces={turnTraces(many, new Set([failing.turn?.id ?? ""]))}
    />
  );

  expect(screen.getAllByTestId("traces-output-failure")).toHaveLength(5);
  expect(fake.gets).toHaveLength(5);
  fireEvent.click(screen.getByRole("button", { name: "3 more failing" }));
  expect(screen.getAllByTestId("traces-output-failure")).toHaveLength(8);
  expect(fake.gets).toHaveLength(8);
});

test("a Profile listed in a checkout with no traces takes the setup page's place until closed", async () => {
  mountTraces(scripted(() => []).api);
  await screen.findByTestId("traces-setup-empty");
  fireEvent.click(screen.getByRole("radio", { name: /Profiles/ }));
  const rows = await screen.findAllByTestId("profiles-row");
  const wholeCommand = rows.find((row) => row.textContent?.includes("Whole command"));

  fireEvent.click(wholeCommand ?? document.body);

  const panel = await screen.findByTestId("profile-panel");

  expect(within(panel).getByTestId("profile-header").textContent).toContain("bun test");
  // With no trace open, the Profile owns the main area (Paper P1).
  await within(panel).findByTestId("flame-chart");
  expect(panel.dataset["place"]).toBe("main");
  expect(screen.queryByTestId("traces-setup-empty")).toBeNull();
  fireEvent.click(within(panel).getByRole("button", { name: "Close profile" }));
  expect(await screen.findByTestId("traces-setup-empty")).not.toBeNull();
});

// 14-16: which of setup, trace and Profile the main panel shows, and what ⌘L adds.

/** A span of the big trace, selected for the span panel. */
const RECALCULATE = "b30e4d1a7c2f9e05";

const mountMode = (api: TracesApi) => {
  const mounted = mountTraces(api);

  mounted.commands.provide(() => ({ keys: ["mode.traces"] }));

  return mounted;
};

/** Runs ⌘L and returns the draft it left. */
const addToSession = (commands: ReturnType<typeof mountMode>["commands"]) => {
  const drafts: Array<string> = [];

  updateDraft(AT.hostKey, AT.sessionId, () => "");
  const stop = onDraftChange((_key, draft) => drafts.push(draft));

  act(() => {
    commands.run("traces.addToSession");
  });
  stop();

  return drafts.at(-1) ?? "";
};

test("a failed probe gives way to a trace opened from the sidebar's own list (14-16)", async () => {
  const fake = scripted(() => FIXTURE_DETAILS);

  fake.publish(() => listening(FIXTURE_DETAILS));

  const probeFails: TracesApi = {
    ...fake.api,
    watch: (at, filter, on) => {
      if (filter?.limit !== 1) return fake.api.watch(at, filter, on);
      on.end?.({ code: "E-TRACES", message: "The probe broke" });

      return () => undefined;
    },
  };

  mountMode(probeFails);
  await screen.findByTestId("traces-setup-failed");
  fireEvent.click((await screen.findAllByTestId("traces-row"))[0] ?? document.body);

  expect(await screen.findByTestId("waterfall")).toBeTruthy();
  expect(screen.queryByTestId("traces-setup-failed")).toBeNull();
});

test("under a Profile in the main area, ⌘L adds the Profile, not the hidden trace", async () => {
  const { commands } = mountMode(fixtureTracesApi("traces"));

  act(() => selectTrace(AT, BIG_TRACE.id));
  await screen.findByTestId("trace-bar");
  act(() => {
    selectProfile(AT, LEDGER_PROFILE);
    setProfileMaximized(AT, true);
  });
  await screen.findByTestId("profile-add-to-session");
  // The button shows before the effect that gives ⌘L its handler has run.
  await waitFor(() => expect(commands.enabled("traces.addToSession")).toBe(true));

  expect(addToSession(commands)).toStartWith("Profile `prof-ledger-api-12`");
});

test("under a Profile in the main area that has no chart yet, ⌘L adds nothing, not the hidden trace", async () => {
  const { commands } = mountMode(fixtureTracesApi("traces"));

  act(() => selectTrace(AT, BIG_TRACE.id));
  await screen.findByTestId("trace-bar");
  act(() => {
    selectProfile(AT, RECORDING_PROFILE);
    setProfileMaximized(AT, true);
  });
  await screen.findByTestId("profile-panel");
  await act(drained);

  expect(addToSession(commands)).toBe("");
});

test("on the service map, ⌘L adds the trace without the span the map doesn't show", async () => {
  const { commands } = mountMode(fixtureTracesApi("traces"));

  act(() => {
    selectTrace(AT, BIG_TRACE.id);
    selectSpan(AT, RECALCULATE);
  });
  await screen.findByTestId("trace-bar");
  await screen.findByTestId("span-panel");
  act(() => setMainView(AT, "map"));

  expect(screen.queryByTestId("span-panel")).toBeNull();
  const draft = addToSession(commands);

  expect(draft).toContain(BIG_TRACE.id.slice(0, 8));
  expect(draft).not.toContain(RECALCULATE);
});

test("a Profile opened over setup shows, whatever trace was selected before", async () => {
  mountMode(scripted(() => []).api);
  await screen.findByTestId("traces-setup-empty");

  act(() => {
    selectTrace(AT, BIG_TRACE.id);
    selectProfile(AT, LEDGER_PROFILE);
  });

  expect((await screen.findByTestId("profile-panel")).dataset["place"]).toBe("main");
  expect(screen.queryByTestId("traces-setup-empty")).toBeNull();
});

test("maximizing from the keyboard keeps focus on the toggle, and the next Profile opened takes none", async () => {
  mountMode(fixtureTracesApi("traces"));

  act(() => {
    selectTrace(AT, BIG_TRACE.id);
    selectProfile(AT, LEDGER_PROFILE);
  });

  const maximize = await screen.findByRole("button", { name: "Maximize the profile" });

  act(() => maximize.focus());
  fireEvent.click(maximize);

  const dock = await screen.findByRole("button", { name: "Dock the profile under the trace" });

  expect(document.activeElement).toBe(dock);
  act(() => dock.blur());
  act(() => selectProfile(AT, null));
  expect(screen.queryByTestId("profile-panel") === null).toBe(true);
  act(() => selectProfile(AT, TRUNCATED_PROFILE));
  await screen.findByTestId("profile-panel");

  expect(document.activeElement?.closest("[data-testid=profile-header]") ?? null).toBeNull();
});
