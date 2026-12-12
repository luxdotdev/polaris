/**
 * One language settings record in Settings → Editor (12-8, ADR 0145): read, retried after a
 * failure, and written one change at a time, so a change made while another is saving is
 * applied to the record that save returns, never to the one both started from.
 */
import type * as P from "@polaris/protocol";
import { createMachineStore, type MachineStore } from "@polaris/view-state";
import { Data } from "effect";
import { createMachine, type EventFromLogic, type SnapshotFrom, types } from "xstate";
import type { LanguageApi } from "../../../../shared/api.ts";
import { readRecord, type SettingsRecord, type SettingsScope, updateRecord } from "./records.ts";

export type Change = (settings: P.LanguageSettingsPatch) => P.LanguageSettingsPatch;

interface Context {
  /** Fences each read reply to the read that asked for it. */
  readonly attempt: number;
  readonly record: SettingsRecord | null;
  /** Changes made while a save is out, written together once it answers. */
  readonly queued: ReadonlyArray<Change>;
}

const START: Context = { attempt: 0, record: null, queued: [] };

/** Every change in order, as one. */
export const together =
  (changes: ReadonlyArray<Change>): Change =>
  (settings) =>
    changes.reduce((s, change) => change(s), settings);

type Enqueue = {
  readonly emit: (event: { type: "write"; record: SettingsRecord; change: Change }) => void;
};

const write = (record: SettingsRecord, change: Change, attempt: number, enq: Enqueue) => {
  enq.emit({ type: "write", record, change });

  return { target: "saving" as const, context: { attempt, record, queued: [] } };
};

const read = ({ context, event }: { context: Context; event: { attempt: number } }) => ({
  target: "reading" as const,
  context: { ...context, attempt: event.attempt },
});

const startWrite = (
  { context, event }: { context: Context; event: { change: Change } },
  enq: Enqueue
) =>
  context.record === null ? undefined : write(context.record, event.change, context.attempt, enq);

export const recordMachine = createMachine({
  id: "settingsRecord",
  schemas: {
    context: types<Context>(),
    events: {
      read: types<{ readonly attempt: number }>(),
      readOk: types<{ readonly attempt: number; readonly record: SettingsRecord }>(),
      readFailed: types<{ readonly attempt: number }>(),
      change: types<{ readonly change: Change }>(),
      saved: types<{ readonly record: SettingsRecord }>(),
      saveFailed: types<Record<string, never>>(),
    },
    emitted: {
      /** Write `change` over `record` with its revision check. */
      write: types<{ readonly record: SettingsRecord; readonly change: Change }>(),
    },
  },
  context: START,
  initial: "idle",
  states: {
    idle: { on: { read } },
    reading: {
      on: {
        readOk: ({ context, event }) =>
          event.attempt === context.attempt
            ? { target: "ready" as const, context: { ...context, record: event.record } }
            : undefined,
        readFailed: ({ context, event }) =>
          event.attempt === context.attempt ? { target: "readFailed" as const } : undefined,
      },
    },
    readFailed: { on: { read } },
    ready: { on: { change: startWrite } },
    saving: {
      on: {
        change: ({ context, event }) => ({
          context: { ...context, queued: [...context.queued, event.change] },
        }),
        saved: ({ context, event }, enq) =>
          context.queued.length === 0
            ? { target: "ready" as const, context: { ...context, record: event.record } }
            : write(event.record, together(context.queued), context.attempt, enq),
        saveFailed: ({ context }) => ({
          target: "saveFailed" as const,
          context: { ...context, queued: [] },
        }),
      },
    },
    saveFailed: { on: { change: startWrite } },
  },
});

export type RecordSnapshot = SnapshotFrom<typeof recordMachine>;

interface Write {
  readonly type: "write";
  readonly record: SettingsRecord;
  readonly change: Change;
}

type RecordEvent = EventFromLogic<typeof recordMachine>;

// SAFETY: the machine emits only `write` (its `schemas.emitted`); xstate types it as any event.
export const recordStore = createMachineStore(recordMachine) as MachineStore<
  RecordSnapshot,
  RecordEvent,
  Write
>;

export const recordKey = (hostKey: string, scope: SettingsScope) =>
  `${hostKey}\u0000${JSON.stringify(scope)}`;

let attempts = 0;

/** Pages showing each key; a record settled with none goes, so the next visit reads it fresh. */
const watchers = new Map<string, number>();

const settledUnwatched = (s: RecordSnapshot) => s.value !== "reading" && s.value !== "saving";

const dropIfUnwatched = (key: string) => {
  if ((watchers.get(key) ?? 0) === 0) recordStore.forgetSettled((k) => k === key, settledUnwatched);
};

/** Reads the key's record unless a read is out or it has one; a reply lands only on its own try. */
export const readInto = (api: LanguageApi, hostKey: string, scope: SettingsScope) => {
  const key = recordKey(hostKey, scope);
  const attempt = ++attempts;

  if (!recordStore.send(key, { type: "read", attempt })) return;

  readRecord(api, hostKey, scope).then(
    (record) => {
      recordStore.send(key, { type: "readOk", attempt, record });
      dropIfUnwatched(key);
    },
    () => {
      recordStore.send(key, { type: "readFailed", attempt });
      dropIfUnwatched(key);
    }
  );
};

/** Steps the key's machine and runs each write it emits: one write out per record. */
export const stepRecord = (
  api: LanguageApi,
  hostKey: string,
  key: string,
  event: RecordEvent,
  committed: (scope: SettingsScope) => void
) => {
  for (const { record, change } of recordStore.step(key, event).emitted)
    updateRecord(api, hostKey, record, change).then(
      (next) => {
        stepRecord(api, hostKey, key, { type: "saved", record: next }, committed);
        committed(next.scope);
        dropIfUnwatched(key);
      },
      () => {
        stepRecord(api, hostKey, key, { type: "saveFailed" }, committed);
        dropIfUnwatched(key);
      }
    );
};

/**
 * A page shows the record: it is read unless one is out or held. The returned close lets a
 * settled record go once no page shows it, and one still out goes when it settles.
 */
export const openRecord = (api: LanguageApi, hostKey: string, scope: SettingsScope) => {
  const key = recordKey(hostKey, scope);

  watchers.set(key, (watchers.get(key) ?? 0) + 1);
  readInto(api, hostKey, scope);

  return () => {
    const left = (watchers.get(key) ?? 1) - 1;

    if (left === 0) watchers.delete(key);
    else watchers.set(key, left);
    dropIfUnwatched(key);
  };
};

/** Tests share the store: no record and no page showing one. */
export const resetRecords = () => {
  watchers.clear();
  recordStore.clear();
};

export type RecordView = Data.TaggedEnum<{
  /** No Daemon or no scope to read (an older Polaris, no Host picked). */
  Unavailable: Record<never, never>;
  Reading: Record<never, never>;
  ReadFailed: Record<never, never>;
  Ready: { readonly record: SettingsRecord; readonly saving: boolean };
  /** The last save failed; the record shown is the last one saved, and a change tries again. */
  SaveFailed: { readonly record: SettingsRecord };
}>;

export const RecordView = Data.taggedEnum<RecordView>();

export const recordViewOf = (available: boolean, snapshot: RecordSnapshot): RecordView => {
  const { record } = snapshot.context;

  if (!available) return RecordView.Unavailable();

  if (snapshot.value === "readFailed") return RecordView.ReadFailed();

  if (record === null) return RecordView.Reading();

  if (snapshot.value === "saveFailed") return RecordView.SaveFailed({ record });

  return RecordView.Ready({ record, saving: snapshot.value === "saving" });
};

/** The record the controls show and write over; null while there is none. */
export const shownRecord = (view: RecordView) =>
  RecordView.$is("Ready")(view) || RecordView.$is("SaveFailed")(view) ? view.record : null;
