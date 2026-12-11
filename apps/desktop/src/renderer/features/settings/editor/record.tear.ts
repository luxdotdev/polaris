/**
 * Tear model for one language settings record (12-8, ADR 0143): several changes in one round,
 * replies held and released in any order, the page closed and opened between a write and its
 * reply. The model keeps what the Daemon stores and says what the card may show.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import * as P from "@polaris/protocol";
import type { IpcError, LanguageApi } from "../../../../shared/api.ts";
import {
  type Change,
  forgetSettledRecord,
  readInto,
  recordKey,
  recordStore,
  recordViewOf,
  shownRecord,
  stepRecord,
} from "./record.ts";
import { type SettingsRecord, withKey } from "./records.ts";

const SCOPE = P.LanguageSettingsScope.cases.App.make({});

const KEY = recordKey("local", SCOPE);

type Field = "formatOnSave" | "downloadLanguageToolsAutomatically";

const FIELDS: ReadonlyArray<Field> = ["formatOnSave", "downloadLanguageToolsAutomatically"];

interface Held {
  readonly method: string;
  readonly release: () => void;
}

interface App {
  record: SettingsRecord;
  /** What every change made so far adds up to, in the order they were made. */
  intended: P.LanguageSettingsPatch;
  readonly held: Held[];
  open: boolean;
  readonly api: LanguageApi;
}

type Act =
  | { readonly op: "change"; readonly field: Field; readonly on: boolean }
  | { readonly op: "release"; readonly index: number }
  | { readonly op: "close" }
  | { readonly op: "open" };

interface Snap {
  readonly writesOut: number;
  readonly held: number;
  readonly view: string;
  readonly shown: P.LanguageSettingsPatch | null;
  readonly stored: P.LanguageSettingsPatch;
  readonly intended: P.LanguageSettingsPatch;
}

/** The Daemon's store with the revision check; every reply waits until the model releases it. */
interface Input {
  readonly expectedRevision?: number;
  readonly settings?: P.LanguageSettingsPatch;
}

type Reply =
  | { readonly ok: true; readonly value: SettingsRecord }
  | { readonly ok: false; readonly error: IpcError };

const fakeApi = (app: () => App): LanguageApi => {
  const answer = (method: string, input: Input): Reply => {
    const a = app();

    if (method === "languages.settings.get") return { ok: true, value: a.record };

    if (input.expectedRevision !== a.record.revision)
      return {
        ok: false,
        error: {
          code: "language",
          message: "conflict",
          languageError: new P.LanguageError({
            reason: "conflict",
            message: "conflict",
            retryable: true,
          }),
        },
      };
    a.record = P.LanguageSettingsRecord.make({
      scope: SCOPE,
      revision: a.record.revision + 1,
      settings: input.settings ?? {},
    });

    return { ok: true, value: a.record };
  };

  return {
    // SAFETY: the record reads and writes only, answered in their output shapes.
    request: ((method: string, input: Input) =>
      new Promise<Reply>((resolve) =>
        app().held.push({ method, release: () => resolve(answer(method, input)) })
      )) as LanguageApi["request"],
    subscribe: () => () => undefined,
  };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const view = () => recordViewOf(true, recordStore.get(KEY));

const recordHost = host<App, Act, null, Snap>({
  open: () => {
    recordStore.clear();
    let app: App | null = null;

    const api = fakeApi(() => {
      if (app === null) throw new Error("no app");

      return app;
    });

    app = {
      record: P.LanguageSettingsRecord.make({ scope: SCOPE, revision: 0, settings: {} }),
      intended: {},
      held: [],
      open: true,
      api,
    };
    readInto(api, "local", SCOPE);

    return app;
  },
  async act(app, a) {
    switch (a.op) {
      case "change": {
        // The switches are enabled only while the card shows a record, as in Preferences.
        if (!app.open || shownRecord(view()) === null) return null;
        const change: Change = withKey(a.field, a.on);

        app.intended = change(app.intended);
        stepRecord(app.api, "local", KEY, { type: "change", change }, () => undefined);
        break;
      }

      case "release": {
        const [held] = app.held.splice(a.index, 1);

        held?.release();
        await settle();
        break;
      }

      case "close":
        app.open = false;
        forgetSettledRecord(KEY);
        break;
      case "open":
        if (!app.open) readInto(app.api, "local", SCOPE);
        app.open = true;
        break;
    }

    return null;
  },
  observe: (app) => {
    const v = view();

    return {
      writesOut: app.held.filter((h) => h.method === "languages.settings.set").length,
      held: app.held.length,
      view: v._tag,
      shown: shownRecord(v)?.settings ?? null,
      stored: app.record.settings,
      intended: app.intended,
    };
  },
  async close(app) {
    while (app.held.length > 0) {
      app.held.shift()?.release();
      await settle();
    }

    recordStore.clear();
  },
});

export default test<Act, Record<never, never>, { record: typeof recordHost }>({
  id: "settings-record",
  maxSteps: 16,
  concurrency: 2,
  hosts: { record: recordHost },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [choice<Act>({ op: "close" }, 1), choice<Act>({ op: "open" }, 1)];

    for (const field of FIELDS)
      for (const on of [false, true]) out.push(choice<Act>({ op: "change", field, on }, 3));

    for (let index = 0; index < w.snapshots.record.held; index++)
      out.push(choice<Act>({ op: "release", index }, 4));

    return out;
  },
  act(w, a) {
    w.hosts.record.send(a);
  },
  check(w) {
    const s = w.snapshots.record;

    // One write per record at a time, however many changes land in one round.
    expect(s.writesOut <= 1, "one-write-out").toEqual(true);
    // Every write succeeds here, so the card never says a save failed.
    expect(s.view === "SaveFailed", "no-false-save-failure").toEqual(false);

    // Once nothing is out, the Daemon holds every change in order and the card shows it.
    if (s.held === 0 && s.view === "Ready") {
      expect(s.stored, "every-change-stored").toEqual(s.intended);
      expect(s.shown, "shows-what-is-stored").toEqual(s.stored);
    }
  },
});
