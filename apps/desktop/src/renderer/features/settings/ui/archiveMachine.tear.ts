/**
 * Interleaving model (ADR 0143) for one Host's auto-archive value (13-6): reads (a reconnect, a
 * Retry) and saves, refused or not, with their replies in any order. A fake Host applies each
 * save as it is sent and answers each read with what it held when asked.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { Result } from "../../../../shared/api.ts";
import { type AfterDays, type ArchiveStore, createArchiveStore } from "./archiveMachine.ts";

const KEY = "mac";

const VALUES: ReadonlyArray<AfterDays> = [7, 14, null];

interface Call {
  readonly kind: "read" | "save";
  readonly reply: () => void;
}

interface App {
  readonly store: ArchiveStore;
  readonly calls: Call[];
  /** What the fake Host holds now. */
  held: AfterDays;
  /** Whether the Host takes the save being sent now. */
  takes: boolean;
}

type Act =
  | { readonly op: "read" }
  | { readonly op: "save"; readonly afterDays: AfterDays; readonly ok: boolean }
  | { readonly op: "reply"; readonly index: number };

interface Snap {
  readonly state: string;
  readonly shown: AfterDays | undefined;
  readonly held: AfterDays;
  readonly inFlight: number;
}

const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A reply held until the model releases it. */
const pending = <A>(app: App, kind: Call["kind"], answer: A) =>
  new Promise<A>((resolve) => {
    app.calls.push({ kind, reply: () => resolve(answer) });
  });

const REFUSED = { ok: false, error: { code: "Refused", message: "No" } } as const;

const open = (): App => {
  const app: App = { store: createArchiveStore(() => client), calls: [], held: 7, takes: true };

  const client = {
    // The Host reads its value as it is asked; the reply may arrive much later.
    read: () =>
      pending<Result<{ readonly afterDays: AfterDays }>>(app, "read", {
        ok: true,
        value: { afterDays: app.held },
      }),
    // The Host applies a save it takes as it is sent, in the order sent.
    save: (_hostKey: string, afterDays: AfterDays) => {
      if (app.takes) app.held = afterDays;

      return pending<Result<unknown>>(app, "save", app.takes ? { ok: true, value: null } : REFUSED);
    },
  };

  return app;
};

const archiveHost = host<App, Act, null, Snap>({
  open,
  async act(app, a) {
    if (a.op === "read") void app.store.read(KEY);
    else if (a.op === "save") {
      app.takes = a.ok;
      void app.store.save(KEY, a.afterDays);
    } else app.calls.splice(a.index, 1)[0]?.reply();
    await drain();

    return null;
  },
  observe: (app) => {
    const s = app.store.get(KEY);

    return { state: s.value, shown: s.context.shown, held: app.held, inFlight: app.calls.length };
  },
  async close(app) {
    for (const call of app.calls.splice(0)) call.reply();
    await drain();
  },
});

export default test<Act, null, { archive: typeof archiveHost }>({
  id: "settings-auto-archive-store",
  maxSteps: 12,
  concurrency: 2,
  hosts: { archive: archiveHost },
  state: () => null,
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "read" }, 3),
      ...VALUES.flatMap((afterDays) =>
        [true, false].map((ok) => choice<Act>({ op: "save", afterDays, ok }, 2))
      ),
    ];

    for (let index = 0; index < w.snapshots.archive.inFlight; index++)
      out.push(choice<Act>({ op: "reply", index }, 4));

    return out;
  },
  act(w, a) {
    w.hosts.archive.send(a);
  },
  check(w) {
    const snap = w.snapshots.archive;

    if (snap.inFlight === 0 && snap.state === "ready")
      expect(snap.shown, "a-settled-row-shows-what-the-host-holds").toEqual(snap.held);
  },
});
