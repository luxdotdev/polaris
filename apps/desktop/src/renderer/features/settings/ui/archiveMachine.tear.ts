/**
 * Interleaving model (ADR 0143) for one Host's auto-archive value (13-6): reads (a reconnect, a
 * Retry) and saves, refused or not, with their replies in any order. A fake Host commits saves in
 * the order sent, each no later than its reply, and a read says what is committed when it answers.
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

interface Save {
  readonly afterDays: AfterDays;
  readonly takes: boolean;
}

interface App {
  readonly store: ArchiveStore;
  readonly calls: Call[];
  /** What the fake Host has committed. */
  held: AfterDays;
  /** Saves sent and not yet committed, in the order sent. */
  readonly queued: Save[];
  /** Saves begun; a save's refusal is reported only while it is the newest. */
  saves: number;
  /** A refusal reported for a save that a newer save had superseded, if any. */
  staleRefusal: number | null;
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
  readonly staleRefusal: number | null;
}

const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A reply held until the model releases it. */
const REFUSED = { ok: false, error: { code: "Refused", message: "No" } } as const;

/** The Host commits every queued save up to and including `save`, in the order sent. */
const commitThrough = (app: App, save: Save | null) => {
  while (app.queued.length > 0) {
    const next = app.queued.shift();

    if (next?.takes === true) app.held = next.afterDays;

    if (next === save) return;
  }
};

/** A reply whose value is read only as it is released, after the Host commits what it must. */
const deferred = <A>(app: App, kind: Call["kind"], answer: () => A) =>
  new Promise<A>((resolve) => {
    app.calls.push({ kind, reply: () => resolve(answer()) });
  });

let takes = true;

const open = async (): Promise<App> => {
  const app: App = {
    store: createArchiveStore(() => client),
    calls: [],
    held: 7,
    queued: [],
    saves: 0,
    staleRefusal: null,
  };

  const client = {
    // A read says what is committed when it answers: saves still queued aren't in it.
    read: () =>
      deferred<Result<{ readonly afterDays: AfterDays }>>(app, "read", () => ({
        ok: true,
        value: { afterDays: app.held },
      })),
    save: (_hostKey: string, afterDays: AfterDays) => {
      const save: Save = { afterDays, takes };

      app.queued.push(save);

      return deferred<Result<unknown>>(app, "save", () => {
        commitThrough(app, save);

        return save.takes ? { ok: true, value: null } : REFUSED;
      });
    },
  };

  // The row starts from a value read, so a save can be the first step.
  takes = true;
  void app.store.read(KEY);
  app.calls.shift()?.reply();
  await drain();

  return app;
};

const archiveHost = host<App, Act, null, Snap>({
  open,
  async act(app, a) {
    if (a.op === "read") void app.store.read(KEY);
    else if (a.op === "save") {
      takes = a.ok;
      const seq = ++app.saves;

      void app.store.save(KEY, a.afterDays).then((refusal) => {
        if (refusal !== null && seq !== app.saves) app.staleRefusal = seq;
      });
    } else app.calls.splice(a.index, 1)[0]?.reply();
    await drain();

    return null;
  },
  observe: (app) => {
    const s = app.store.get(KEY);

    return {
      state: s.value,
      shown: s.context.shown,
      // Settled means every save sent has been committed too.
      held: app.queued.length === 0 ? app.held : -1,
      inFlight: app.calls.length,
      staleRefusal: app.staleRefusal,
    };
  },
  async close(app) {
    for (const call of app.calls.splice(0)) call.reply();
    await drain();
  },
});

export default test<Act, null, { archive: typeof archiveHost }>({
  id: "settings-auto-archive-store",
  maxSteps: 10,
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

    expect(snap.staleRefusal, "only-the-newest-save-reports-a-refusal").toEqual(null);
  },
});
