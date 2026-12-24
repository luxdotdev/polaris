/**
 * Interleaving model (ADR 0143) for the CodexBar switch (ENG-1281): the user's flips, the page
 * closing and opening, reconnects, replies that arrive, refuse or are lost (stored or not), and
 * the Host being removed with its key taken by another machine.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { Result } from "../../../shared/api.ts";
import { createCodexBar } from "./codexBar.ts";
import { codexBarSwitches, type HostUsage } from "./model/byHost.ts";

const KEY = "studio";

type Outcome = "answered" | "refused" | "lost" | "lost-after-stored";

interface Call {
  readonly kind: "read" | "write";
  readonly machine: number;
  readonly settle: (outcome: Outcome) => void;
}

interface App {
  readonly bar: ReturnType<typeof createCodexBar>;
  readonly calls: Call[];
  /** The machine behind the key now, and what it stores. */
  machine: number;
  stored: boolean | null;
  epoch: number;
  /** A page shows the Host; set before it asks, so its own read counts as wanted. */
  open: boolean;
  release: () => void;
  /** The last settled request was a read that failed on this connection: the switch may wait. */
  readFailed: boolean;
  readsWithoutPage: number;
}

type Act =
  | { readonly op: "flip" }
  | { readonly op: "open" }
  | { readonly op: "close" }
  | { readonly op: "reconnect" }
  | { readonly op: "replace"; readonly stored: boolean | null }
  | { readonly op: "reply"; readonly index: number; readonly outcome: Outcome };

interface Snap {
  readonly open: boolean;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly stored: boolean | null;
  readonly calls: ReadonlyArray<Pick<Call, "kind" | "machine">>;
  readonly machine: number;
  readonly readFailed: boolean;
  readonly readsWithoutPage: number;
}

const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

const FOUND: ReadonlyArray<HostUsage> = [
  { key: KEY, buckets: [], limits: [], indexing: false, codexbarFound: true },
];

const LOST = { ok: false, error: { code: "RpcClientError", message: "socket closed" } } as const;

const REFUSED = { ok: false, error: { code: "NotGranted", message: "only the user can" } } as const;

const resultOf = <A>(outcome: Outcome, value: () => A): Result<A> => {
  if (outcome === "answered") return { ok: true, value: value() };

  return outcome === "refused" ? REFUSED : LOST;
};

const switchOf = (app: App) => codexBarSwitches(FOUND, app.bar.store.getState())[0];

const show = (app: App) => {
  app.release();
  app.open = true;
  app.release = app.bar.show(KEY, app.epoch);
};

const hide = (app: App) => {
  app.release();
  app.open = false;
};

const open = async (): Promise<App> => {
  const calls: Call[] = [];

  const app: App = {
    bar: createCodexBar(
      {
        read: () =>
          new Promise((resolve) => {
            const { machine, epoch } = app;

            if (!app.open) app.readsWithoutPage += 1;
            calls.push({
              kind: "read",
              machine,
              settle: (outcome) => {
                if (machine === app.machine)
                  app.readFailed = outcome !== "answered" && epoch === app.epoch;

                resolve(resultOf(outcome, () => (machine === app.machine ? app.stored : null)));
              },
            });
          }),
        write: (_hostKey, enabled) =>
          new Promise((resolve) => {
            const { machine } = app;

            calls.push({
              kind: "write",
              machine,
              settle: (outcome) => {
                const stores = outcome === "answered" || outcome === "lost-after-stored";

                if (machine === app.machine) {
                  app.readFailed = false;

                  if (stores) app.stored = enabled;
                }

                resolve(resultOf(outcome, () => null));
              },
            });
          }),
      },
      () => undefined
    ),
    calls,
    machine: 0,
    stored: null,
    epoch: 1,
    open: false,
    release: () => undefined,
    readFailed: false,
    readsWithoutPage: 0,
  };

  show(app);

  return app;
};

const replace = (app: App, stored: boolean | null) => {
  const shown = app.open;

  hide(app);
  app.bar.keepHosts(new Set());
  app.machine += 1;
  app.stored = stored;
  app.readFailed = false;

  // The new machine's connection counts from one again.
  app.epoch = 1;

  if (shown) show(app);
};

const settingsHost = host<App, Act, null, Snap>({
  open,
  async act(app, a) {
    if (a.op === "flip") app.bar.flip(KEY, switchOf(app)?.checked !== true);
    else if (a.op === "open") show(app);
    else if (a.op === "close") hide(app);
    else if (a.op === "reconnect") {
      app.epoch += 1;

      if (app.open) show(app);
    } else if (a.op === "replace") replace(app, a.stored);
    else app.calls.splice(a.index, 1)[0]?.settle(a.outcome);
    await drain();

    return null;
  },
  observe(app) {
    const shown = switchOf(app);

    return {
      open: app.open,
      checked: shown?.checked === true,
      disabled: shown?.disabled !== false,
      stored: app.stored,
      calls: app.calls.map(({ kind, machine }) => ({ kind, machine })),
      machine: app.machine,
      readFailed: app.readFailed,
      readsWithoutPage: app.readsWithoutPage,
    };
  },
  async close(app) {
    hide(app);

    while (app.calls.length > 0) {
      for (const call of app.calls.splice(0)) call.settle("answered");
      await drain();
    }
  },
});

export default test<Act, null, { settings: typeof settingsHost }>({
  id: "settings-codexbar-switch",
  maxSteps: 14,
  concurrency: 2,
  hosts: { settings: settingsHost },
  state: () => null,
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.settings;

    const out: Choice<Act>[] = [
      choice<Act>({ op: "flip" }, 4),
      choice<Act>({ op: "reconnect" }, 3),
      choice<Act>({ op: snap.open ? "close" : "open" }, 2),
      choice<Act>({ op: "replace", stored: false }, 1),
      choice<Act>({ op: "replace", stored: null }, 1),
    ];

    for (const [index, call] of snap.calls.entries()) {
      out.push(choice<Act>({ op: "reply", index, outcome: "answered" }, 5));
      out.push(choice<Act>({ op: "reply", index, outcome: "lost" }, 2));

      if (call.kind === "write") {
        out.push(choice<Act>({ op: "reply", index, outcome: "refused" }, 2));
        out.push(choice<Act>({ op: "reply", index, outcome: "lost-after-stored" }, 3));
      }
    }

    return out;
  },
  act(w, a) {
    w.hosts.settings.send(a);
  },
  check(w) {
    const snap = w.snapshots.settings;
    const out = snap.calls.filter((call) => call.machine === snap.machine);

    expect(out.length <= 1, "one-request-at-a-time").toEqual(true);
    expect(snap.readsWithoutPage, "no-read-without-a-page").toEqual(0);

    if (!snap.disabled)
      expect(snap.checked, "a-usable-switch-shows-what-the-host-stores").toEqual(
        snap.stored !== false
      );

    if (snap.open && out.length === 0 && !snap.readFailed)
      expect(snap.disabled, "an-open-page-settles-on-a-usable-switch").toEqual(false);
  },
});
