/**
 * Tear model for one language settings record (12-8, ADR 0143): several changes in one round,
 * replies held and released in any order or failed, the page closed and opened between a write and
 * its reply, and another client writing while it is closed. The model keeps what the Daemon stores.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import * as P from "@polaris/protocol";
import type { IpcError, LanguageApi } from "../../../../shared/api.ts";
import {
  type Change,
  openRecord,
  recordKey,
  recordStore,
  recordViewOf,
  resetRecords,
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
  readonly release: (fail: boolean) => void;
}

interface App {
  record: SettingsRecord;
  /** What every change made so far adds up to, in the order they were made. */
  intended: P.LanguageSettingsPatch;
  readonly held: Held[];
  /** Closes the page; null while it is closed. */
  close: (() => void) | null;
  /** How the last reply of each kind answered since the page opened; none before one did. */
  lastRead: "none" | "ok" | "failed";
  lastWrite: "none" | "ok" | "failed";
  readonly api: LanguageApi;
}

type Act =
  | { readonly op: "change"; readonly field: Field; readonly on: boolean }
  | { readonly op: "release"; readonly index: number; readonly fail: boolean }
  | { readonly op: "close" }
  | { readonly op: "open" }
  /** Another client changes the record while this page is closed. */
  | { readonly op: "elsewhere"; readonly field: Field };

interface Snap {
  readonly open: boolean;
  readonly writesOut: number;
  readonly held: number;
  readonly lastRead: App["lastRead"];
  readonly lastWrite: App["lastWrite"];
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

  const failed: Reply = {
    ok: false,
    error: { code: "language", message: "unreachable" },
  };

  const settled = (method: string, reply: Reply) => {
    const a = app();
    const outcome = reply.ok ? "ok" : "failed";

    if (method === "languages.settings.get") a.lastRead = outcome;
    else a.lastWrite = outcome;

    return reply;
  };

  return {
    // SAFETY: the record reads and writes only, answered in their output shapes.
    request: ((method: string, input: Input) =>
      new Promise<Reply>((resolve) =>
        app().held.push({
          method,
          release: (fail) => resolve(settled(method, fail ? failed : answer(method, input))),
        })
      )) as LanguageApi["request"],
    subscribe: () => () => undefined,
  };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const view = () => recordViewOf(true, recordStore.get(KEY));

const recordHost = host<App, Act, null, Snap>({
  open: () => {
    resetRecords();
    let app: App | null = null;

    const api = fakeApi(() => {
      if (app === null) throw new Error("no app");

      return app;
    });

    app = {
      record: P.LanguageSettingsRecord.make({ scope: SCOPE, revision: 0, settings: {} }),
      intended: {},
      held: [],
      close: null,
      lastRead: "none",
      lastWrite: "none",
      api,
    };
    app.close = openRecord(api, "local", SCOPE);

    return app;
  },
  async act(app, a) {
    switch (a.op) {
      case "change": {
        // The switches are enabled only while the card shows a record, as in Preferences.
        if (app.close === null || shownRecord(view()) === null) return null;
        const change: Change = withKey(a.field, a.on);

        app.intended = change(app.intended);
        stepRecord(app.api, "local", KEY, { type: "change", change }, () => undefined);
        break;
      }

      case "release": {
        const [held] = app.held.splice(a.index, 1);

        held?.release(a.fail);
        await settle();

        // A failed save drops the changes it carried and those queued behind it.
        if (a.fail && held?.method === "languages.settings.set") app.intended = app.record.settings;
        break;
      }

      case "close":
        app.close?.();
        app.close = null;
        break;
      case "open":
        if (app.close !== null) return null;
        app.lastRead = "none";
        app.lastWrite = "none";
        app.close = openRecord(app.api, "local", SCOPE);
        break;
      case "elsewhere": {
        // Only while nothing this page wrote is still out, so no save here loses to it.
        if (app.close !== null || app.held.some((h) => h.method !== "languages.settings.get"))
          return null;
        const change = withKey(a.field, !(app.record.settings[a.field] ?? true));

        app.record = P.LanguageSettingsRecord.make({
          scope: SCOPE,
          revision: app.record.revision + 1,
          settings: change(app.record.settings),
        });
        app.intended = change(app.intended);
        break;
      }
    }

    return null;
  },
  observe: (app) => {
    const v = view();

    return {
      open: app.close !== null,
      writesOut: app.held.filter((h) => h.method === "languages.settings.set").length,
      held: app.held.length,
      lastRead: app.lastRead,
      lastWrite: app.lastWrite,
      view: v._tag,
      shown: shownRecord(v)?.settings ?? null,
      stored: app.record.settings,
      intended: app.intended,
    };
  },
  async close(app) {
    while (app.held.length > 0) {
      app.held.shift()?.release(false);
      await settle();
    }

    resetRecords();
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

    for (const field of FIELDS) {
      out.push(choice<Act>({ op: "elsewhere", field }, 1));

      for (const on of [false, true]) out.push(choice<Act>({ op: "change", field, on }, 3));
    }

    for (let index = 0; index < w.snapshots.record.held; index++) {
      out.push(choice<Act>({ op: "release", index, fail: false }, 4));
      out.push(choice<Act>({ op: "release", index, fail: true }, 1));
    }

    return out;
  },
  act(w, a) {
    w.hosts.record.send(a);
  },
  check(w) {
    const s = w.snapshots.record;

    // One write per record at a time, however many changes land in one round.
    expect(s.writesOut <= 1, "one-write-out").toEqual(true);

    if (!s.open) return;
    // The card says a save or read failed exactly when the last one since it opened did.
    expect(s.view === "SaveFailed", "save-failure-shown").toEqual(
      s.lastWrite === "failed" && s.writesOut === 0
    );

    if (s.lastWrite === "none")
      expect(s.view === "ReadFailed", "read-failure-shown").toEqual(s.lastRead === "failed");

    // Once nothing is out, the Daemon holds every change in order and the card shows it, even
    // one another client made while the page was closed.
    if (s.held === 0 && s.view === "Ready") {
      expect(s.stored, "every-change-stored").toEqual(s.intended);
      expect(s.shown, "shows-what-is-stored").toEqual(s.stored);
    }
  },
});
