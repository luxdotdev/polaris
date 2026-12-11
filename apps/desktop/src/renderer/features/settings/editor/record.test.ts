/** Settings → Editor's records (12-8) and custom server form (12-9): every step, every input. */
import * as P from "@polaris/protocol";
import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { EventFromLogic } from "xstate";
import { serverFormOf, ServerForm } from "./CustomServers.tsx";
import { type Change, recordMachine, recordViewOf, shownRecord, together } from "./record.ts";
import { withKey } from "./records.ts";

const APP = P.LanguageSettingsScope.cases.App.make({});

const rev = (revision: number) =>
  P.LanguageSettingsRecord.make({ scope: APP, revision, settings: {} });

const FORMAT: Change = withKey("formatOnSave", false);

const DOWNLOAD: Change = withKey("downloadLanguageToolsAutomatically", false);

type Event = EventFromLogic<typeof recordMachine>;

const EVENTS: ReadonlyArray<Event> = [
  { type: "read", attempt: 1 },
  { type: "read", attempt: 2 },
  { type: "readOk", attempt: 1, record: rev(0) },
  { type: "readOk", attempt: 2, record: rev(0) },
  { type: "readFailed", attempt: 1 },
  { type: "readFailed", attempt: 2 },
  { type: "change", change: FORMAT },
  { type: "change", change: DOWNLOAD },
  { type: "saved", record: rev(1) },
  { type: "saveFailed" },
];

const walk = walkMachine(recordMachine, {
  events: EVENTS,
  // Two queued changes are enough to see the order; more would never end.
  eventsIn: (s) =>
    s.context.queued.length >= 2 ? EVENTS.filter((e) => e.type !== "change") : EVENTS,
});

test("a write goes out only when none is: first from a settled record, then as the last one answers", () => {
  for (const { state, event, actions } of walk.edges) {
    if (actions.length === 0) continue;
    expect(actions).toHaveLength(1);
    expect(state.value === "saving" ? event.type : "settled").toBe(
      state.value === "saving" ? "saved" : "settled"
    );
  }
});

test("a change made while saving is written next, over the saved record, after those before it", () => {
  for (const { state, event, nextState, actions } of walk.edges) {
    if (state.value !== "saving" || event.type !== "saved" || state.context.queued.length === 0)
      continue;
    // SAFETY: the record machine emits only `write`, and an edge's actions carry it as `event`.
    const write = (actions[0] as { readonly event?: { record: unknown; change: Change } }).event;

    expect(write?.record).toEqual(event.record);
    expect(write?.change({})).toEqual(together(state.context.queued)({}));
    expect(nextState.context.queued).toEqual([]);
  }
});

test("a read reply lands only on its own try", () => {
  for (const { state, event, nextState } of walk.edges)
    if (
      (event.type === "readOk" || event.type === "readFailed") &&
      event.attempt !== state.context.attempt
    )
      expect(nextState).toBe(state);
});

test("the controls show a record exactly when the machine holds one, and a failed save keeps it", () => {
  for (const state of walk.states)
    expect(shownRecord(recordViewOf(true, state)) === null).toBe(
      state.context.record === null || state.value === "readFailed"
    );

  for (const { state, event, nextState } of walk.edges)
    if (event.type === "saveFailed") expect(nextState.context.record).toBe(state.context.record);
});

test("a failed read is told apart from one still out, and both can be tried again", () => {
  for (const state of walk.states) {
    const tag = recordViewOf(true, state)._tag;

    if (state.value === "readFailed") expect(tag).toBe("ReadFailed");

    if (state.value === "reading") expect(tag).toBe("Reading");
  }

  expect(
    walk.edges.some((e) => e.state.value === "readFailed" && e.nextState.value === "reading")
  ).toBe(true);
});

const IDS: ReadonlyArray<ReadonlyArray<string>> = [[], ["zls"], ["zls", "other"]];

test("the form edits exactly a server the Host still has", () => {
  forEveryCombination({ editing: [null, "zls", "gone"], ids: IDS }, ({ editing, ids }) => {
    const form = serverFormOf(editing, ids);

    expect(ServerForm.$is("Editing")(form)).toBe(editing !== null && ids.includes(editing));
  });
});
