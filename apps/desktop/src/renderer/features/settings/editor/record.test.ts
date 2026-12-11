/** Settings → Editor's records (12-8) and custom server form (12-9): every step, every input. */
import * as P from "@polaris/protocol";
import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { afterEach, expect, test } from "bun:test";
import type { EventFromLogic } from "xstate";
import type { LanguageApi } from "../../../../shared/api.ts";
import { disabledReason } from "./Advanced.tsx";
import { serverFormOf, ServerForm } from "./CustomServers.tsx";
import {
  type Change,
  openRecord,
  recordKey,
  recordMachine,
  recordStore,
  RecordView,
  recordViewOf,
  resetRecords,
  shownRecord,
  together,
} from "./record.ts";
import { withKey } from "./records.ts";

afterEach(resetRecords);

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

test("a write goes out exactly on a change to a settled record, or when a save answers with changes queued", () => {
  for (const { state, event, actions } of walk.edges) {
    const fromSettled =
      (state.value === "ready" || state.value === "saveFailed") && event.type === "change";

    const next =
      state.value === "saving" && event.type === "saved" && state.context.queued.length > 0;

    expect(actions.length).toBe(fromSettled || next ? 1 : 0);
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

test("each view shows exactly in its own states, with the machine's record and whether a save is out", () => {
  for (const available of [false, true])
    for (const state of walk.states) {
      const view = recordViewOf(available, state);
      const on = (...values: ReadonlyArray<string>) => available && values.includes(state.value);

      expect(RecordView.$is("Unavailable")(view)).toBe(!available);
      expect(RecordView.$is("Reading")(view)).toBe(on("idle", "reading"));
      expect(RecordView.$is("ReadFailed")(view)).toBe(on("readFailed"));
      expect(RecordView.$is("Ready")(view)).toBe(on("ready", "saving"));
      expect(RecordView.$is("SaveFailed")(view)).toBe(on("saveFailed"));

      if (RecordView.$is("Ready")(view)) {
        expect(view.record === state.context.record).toBe(true);
        expect(view.saving).toBe(state.value === "saving");
      }

      if (RecordView.$is("SaveFailed")(view))
        expect(view.record === state.context.record).toBe(true);
    }

  expect(
    walk.edges.some((e) => e.state.value === "readFailed" && e.nextState.value === "reading")
  ).toBe(true);
});

const SCOPE = APP;

/** A Daemon whose replies wait until the test answers them. */
const heldApi = () => {
  const held: Array<() => void> = [];
  let revision = 0;

  const api: LanguageApi = {
    // SAFETY: only `languages.settings.get` is asked here, answered in its output shape.
    request: () =>
      new Promise((resolve) => held.push(() => resolve({ ok: true, value: rev(revision++) }))),
    subscribe: () => () => undefined,
  };

  return { api, held };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a read that lands after the page closed is not served to the next visit", async () => {
  const { api, held } = heldApi();
  const key = recordKey("local", SCOPE);

  const close = openRecord(api, "local", SCOPE);

  close();
  held.shift()?.();
  await flush();
  openRecord(api, "local", SCOPE);

  expect(held).toHaveLength(1);
  expect(recordViewOf(true, recordStore.get(key))._tag).toBe("Reading");
});

test("a record another page still shows stays when one page closes", async () => {
  const { api, held } = heldApi();
  const key = recordKey("local", SCOPE);

  openRecord(api, "local", SCOPE);
  const close = openRecord(api, "local", SCOPE);

  held.shift()?.();
  await flush();
  close();

  expect(shownRecord(recordViewOf(true, recordStore.get(key)))).toEqual(rev(0));
});

test("Advanced's forms open exactly once a record shows, and say why not otherwise", () => {
  const views: ReadonlyArray<RecordView> = [
    RecordView.Unavailable(),
    RecordView.Reading(),
    RecordView.ReadFailed(),
    RecordView.Ready({ record: rev(0), saving: false }),
    RecordView.Ready({ record: rev(0), saving: true }),
    RecordView.SaveFailed({ record: rev(0) }),
  ];

  for (const view of views) {
    const reason = disabledReason(view, "Studio");

    expect(reason === null).toBe(shownRecord(view) !== null);
    expect(reason?.startsWith("Couldn't read") ?? false).toBe(RecordView.$is("ReadFailed")(view));
    expect(reason?.startsWith("Reading") ?? false).toBe(RecordView.$is("Reading")(view));
  }
});

const IDS: ReadonlyArray<ReadonlyArray<string>> = [[], ["zls"], ["zls", "other"]];

test("the form edits exactly a server the Host still has", () => {
  forEveryCombination({ editing: [null, "zls", "gone"], ids: IDS }, ({ editing, ids }) => {
    const form = serverFormOf(editing, ids);

    expect(ServerForm.$is("Editing")(form)).toBe(editing !== null && ids.includes(editing));

    if (ServerForm.$is("Editing")(form)) expect(form.id).toBe(editing ?? "");
  });
});
