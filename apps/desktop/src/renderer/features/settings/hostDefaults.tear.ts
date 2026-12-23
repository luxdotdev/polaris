/**
 * Interleaving model (ADR 0143) for one Host's Constellation defaults (ENG-1724): the user's
 * changes, taken or refused, reads, and an agent or the CLI changing a setting on the Host, with
 * replies in any order. The fake Host commits changes in the order sent, each by its reply.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { RefusableView } from "@polaris/view-state";
import type { Result } from "../../../shared/api.ts";
import { createHostDefaults, defaultsViewOf } from "./hostDefaults.ts";
import type { DefaultChange, HostDefaults } from "./model/constellationDefaults.ts";

const HOST = "studio";

const KEYS = ["backend", "ui"] as const;

const MODELS = ["a", "b"] as const;

type Key = (typeof KEYS)[number];

type Held = Readonly<Record<Key, string>>;

interface Sent {
  readonly change: DefaultChange;
  readonly takes: boolean;
}

interface App {
  readonly defaults: ReturnType<typeof createHostDefaults>;
  readonly calls: Array<() => void>;
  settings: HostDefaults;
  readonly queued: Sent[];
  /** Changes the user made, and the ones the Host was sent, one line each. */
  readonly asked: string[];
  readonly written: string[];
  takes: boolean;
}

type Act =
  | { readonly op: "read" }
  | { readonly op: "user"; readonly key: Key; readonly model: string; readonly ok: boolean }
  | { readonly op: "elsewhere"; readonly key: Key; readonly model: string }
  | { readonly op: "reply"; readonly index: number };

interface Snap {
  readonly shown: Held | null;
  readonly held: Held;
  readonly inFlight: number;
  readonly asked: ReadonlyArray<string>;
  readonly written: ReadonlyArray<string>;
}

const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

const pick = (model: string) => ({ harness: "codex", model });

const heldOf = (settings: HostDefaults): Held => ({
  backend: settings.backend?.model ?? "",
  ui: settings.ui?.model ?? "",
});

const commitThrough = (app: App, sent: Sent) => {
  while (app.queued.length > 0) {
    const next = app.queued.shift();

    if (next?.takes === true)
      app.settings = { ...app.settings, [next.change.key]: next.change.value };

    if (next === sent) return;
  }
};

const REFUSED = { ok: false, error: { code: "Refused", message: "No" } } as const;

const open = async (): Promise<App> => {
  const app: App = {
    defaults: createHostDefaults({
      read: () =>
        new Promise((resolve) => {
          app.calls.push(() => resolve({ ok: true, value: { settings: app.settings } }));
        }),
      change: (_hostKey, change) => {
        const sent: Sent = { change, takes: app.takes };

        app.written.push(JSON.stringify(change));
        app.queued.push(sent);

        return new Promise<Result<null>>((resolve) => {
          app.calls.push(() => {
            // Answered already when a later change's reply came first.
            if (app.queued.includes(sent)) commitThrough(app, sent);
            resolve(sent.takes ? { ok: true, value: null } : REFUSED);
          });
        });
      },
    }),
    calls: [],
    settings: { defaults: null, backend: pick("a"), ui: pick("a"), inspector: null },
    queued: [],
    asked: [],
    written: [],
    takes: true,
  };

  void app.defaults.read(HOST);
  app.calls.shift()?.();
  await drain();

  return app;
};

const settingsHost = host<App, Act, null, Snap>({
  open,
  async act(app, a) {
    if (a.op === "read") void app.defaults.read(HOST);
    else if (a.op === "elsewhere") {
      app.settings = { ...app.settings, [a.key]: pick(a.model) };
      // The user comes back to the window.
      void app.defaults.read(HOST);
    } else if (a.op === "user") {
      const change: DefaultChange = { key: a.key, value: pick(a.model) };

      app.takes = a.ok;
      app.asked.push(JSON.stringify(change));
      void app.defaults.change(HOST, change);
    } else app.calls.splice(a.index, 1)[0]?.();
    await drain();

    return null;
  },
  observe(app) {
    const entry = app.defaults.store.getState()[HOST];
    const view = entry === undefined ? null : defaultsViewOf(entry, "connected");

    return {
      shown: view !== null && RefusableView.$is("Ready")(view) ? heldOf(view.value) : null,
      held: heldOf(app.settings),
      inFlight: app.calls.length,
      asked: [...app.asked],
      written: [...app.written],
    };
  },
  async close(app) {
    while (app.calls.length > 0) {
      for (const reply of app.calls.splice(0)) reply();
      await drain();
    }
  },
});

export default test<Act, null, { settings: typeof settingsHost }>({
  id: "settings-host-defaults",
  maxSteps: 12,
  concurrency: 2,
  hosts: { settings: settingsHost },
  state: () => null,
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [choice<Act>({ op: "read" }, 2)];

    for (const key of KEYS)
      for (const model of MODELS) {
        out.push(choice<Act>({ op: "elsewhere", key, model }, 1));

        for (const ok of [true, false]) out.push(choice<Act>({ op: "user", key, model, ok }, 1));
      }

    for (let index = 0; index < w.snapshots.settings.inFlight; index++)
      out.push(choice<Act>({ op: "reply", index }, 4));

    return out;
  },
  act(w, a) {
    w.hosts.settings.send(a);
  },
  check(w) {
    const snap = w.snapshots.settings;

    expect(snap.written, "the-host-is-sent-only-what-the-user-changed").toEqual(snap.asked);

    if (snap.inFlight === 0)
      expect(snap.shown, "a-settled-page-shows-what-the-host-holds").toEqual(snap.held);
  },
});
