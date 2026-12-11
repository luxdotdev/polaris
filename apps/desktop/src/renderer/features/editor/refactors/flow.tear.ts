/**
 * The refactor controller (05-6) under interleavings: an offer, Accept, Check again and a restore
 * started in any order, the Host's answers in any order, a Cancel between. Only the current try's
 * answer lands, a restore never writes over what the user started, and nothing runs twice. A failed
 * restore is the strip's alone: the preview's Accept never reads it.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { RefactorController } from "./controller.ts";
import { type Preview, RefactorCoordinator } from "./coordinator.ts";
import type { DraftGroup } from "./group.ts";
import { memoryGroups } from "./storage.ts";
import { doc, fixture, proposal } from "./testing.ts";
import { PreviewRegion, refactorViewOf } from "./view.ts";

type Kind = "preview" | "accept" | "status" | "restore";

interface Call {
  readonly kind: Kind;
  readonly answer: (ok: boolean) => void;
  done: Promise<void>;
}

interface App {
  readonly controller: RefactorController;
  readonly calls: Call[];
  next: number;
}

type Act =
  | { readonly op: "offer" }
  | { readonly op: "accept" }
  | { readonly op: "check" }
  | { readonly op: "restore" }
  | { readonly op: "cancel" }
  | { readonly op: "reply"; readonly index: number; readonly ok: boolean };

interface Snap {
  readonly phase: string;
  readonly preview: boolean;
  readonly group: string | null;
  readonly error: boolean;
  readonly restoreError: boolean;
  /** The preview's failure words, or null with no preview. */
  readonly previewFailure: boolean | null;
  readonly calls: ReadonlyArray<Kind>;
}

const PREVIEW: Preview = {
  proposal: proposal(),
  originals: [doc("/a"), doc("/b")],
  documents: [doc("/a"), doc("/b")],
  touched: ["/a", "/b"],
  fingerprint: "f".repeat(64),
};

const groupNamed = (id: string): DraftGroup => ({
  format: 2,
  id,
  operationId: `${id}-operation`,
  hostKey: "host",
  revision: 0,
  updatedAt: 0,
  fingerprint: "f".repeat(64),
  proposal: proposal(),
  originals: [doc("/a")],
  documents: [doc("/a")],
  touched: ["/a"],
  state: "applied",
  outcome: null,
  message: "",
});

/** A coordinator whose Host answers when the model says, each call in the order it was made. */
class HeldCoordinator extends RefactorCoordinator {
  constructor(private readonly app: () => App) {
    const memory = memoryGroups();

    super({ ...memory, list: () => held(app, "restore", () => []) }, fixture().port, "utf-16");
  }

  override preview() {
    return held(this.app, "preview", () => PREVIEW);
  }

  override accept() {
    return held(this.app, "accept", () => groupNamed(`accepted-${++this.app().next}`));
  }

  override status() {
    return held(this.app, "status", () => groupNamed(`checked-${++this.app().next}`));
  }
}

const held = <A>(app: () => App, kind: Kind, value: () => A) =>
  new Promise<A>((resolve, reject) => {
    app().calls.push({
      kind,
      answer: (ok) => (ok ? resolve(value()) : reject(new Error(`${kind} failed`))),
      done: Promise.resolve(),
    });
  });

/** Lets a started call reach the fake Host (a restore awaits the authority first). */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const start = async (app: App, run: () => Promise<void>) => {
  const before = app.calls.length;
  const done = run().catch(() => undefined);
  await flush();
  const call = app.calls[before];

  if (call !== undefined) call.done = done;
};

const refactors = host<App, Act, null, Snap>({
  open() {
    let app: App | null = null;

    const controller = new RefactorController(
      "host",
      new HeldCoordinator(() => {
        if (app === null) throw new Error("no app");

        return app;
      })
    );

    app = { controller, calls: [], next: 0 };

    return app;
  },
  async act(app, a) {
    const c = app.controller;

    switch (a.op) {
      case "offer":
        return start(app, () => c.offer(proposal())).then(() => null);
      case "accept":
        return start(app, () => c.accept()).then(() => null);
      case "check":
        return start(app, () => c.status()).then(() => null);
      case "restore":
        return start(app, () => c.restore()).then(() => null);
      case "cancel":
        await c.reject();

        return null;
      case "reply": {
        const [call] = app.calls.splice(a.index, 1);

        call?.answer(a.ok);
        await call?.done;
        await flush();

        return null;
      }
    }
  },
  observe: (app) => {
    const s = app.controller.state.getState();
    const { preview } = refactorViewOf(s);

    return {
      phase: s.phase.value,
      preview: s.preview !== null,
      group: s.group?.id ?? null,
      error: s.error !== null,
      restoreError: s.restoreError !== null,
      previewFailure: PreviewRegion.$is("Shown")(preview) ? preview.failure !== "none" : null,
      calls: app.calls.map((call) => call.kind),
    };
  },
  async close(app) {
    for (const call of app.calls.splice(0)) {
      call.answer(false);
      await call.done;
    }
  },
});

type Phase = "idle" | "previewing" | "working" | "restoring";

interface State {
  phase: Phase;
  preview: boolean;
  /** The group shown: "accepted", "checked" or null; the fake's ids are matched by prefix. */
  group: "accepted" | "checked" | "recovered" | null;
  error: boolean;
  restoreError: boolean;
  /** Each call in flight, and the one whose answer lands. */
  calls: Array<{ readonly kind: Kind; readonly token: number }>;
  live: number | null;
  next: number;
}

const free = (s: State) => s.phase === "idle" || s.phase === "restoring";

const begin = (s: State, phase: Phase, kind: Kind) => {
  s.phase = phase;
  s.live = ++s.next;
  s.calls.push({ kind, token: s.live });
};

const answered = (s: State, kind: Kind, ok: boolean) => {
  s.phase = "idle";
  s.live = null;

  if (!ok) {
    if (kind === "restore") s.restoreError = true;
    else s.error = true;

    return;
  }

  if (kind === "preview") s.preview = true;
  else if (kind === "accept") {
    s.group = "accepted";
    s.preview = false;
  } else if (kind === "status") s.group = "checked";
  else s.group = null;
};

export default test<Act, State, { refactors: typeof refactors }>({
  id: "editor-refactor-flow",
  maxSteps: 14,
  hosts: { refactors },
  state: () => ({
    phase: "idle",
    preview: false,
    group: null,
    error: false,
    restoreError: false,
    calls: [],
    live: null,
    next: 0,
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "offer" }, 2),
      choice<Act>({ op: "accept" }, 2),
      choice<Act>({ op: "check" }),
      choice<Act>({ op: "restore" }, 2),
      choice<Act>({ op: "cancel" }),
    ];

    for (let index = 0; index < w.snapshots.refactors.calls.length; index++) {
      out.push(choice<Act>({ op: "reply", index, ok: true }, 3));
      out.push(choice<Act>({ op: "reply", index, ok: false }));
    }

    return out;
  },
  act(w, a) {
    const s = w.state;

    if (a.op === "offer" && free(s) && !s.preview) {
      s.error = false;
      begin(s, "previewing", "preview");
    } else if (a.op === "accept" && free(s) && s.preview) {
      s.error = false;
      begin(s, "working", "accept");
    } else if (a.op === "check" && free(s) && s.group !== null) {
      s.error = false;
      begin(s, "working", "status");
    } else if (a.op === "restore" && free(s)) {
      s.group = null;
      s.restoreError = false;
      begin(s, "restoring", "restore");
    } else if (a.op === "cancel" && s.preview && free(s)) {
      s.preview = false;
      s.error = false;
    } else if (a.op === "reply") {
      const [call] = s.calls.splice(a.index, 1);

      if (call !== undefined && call.token === s.live) answered(s, call.kind, a.ok);
    }

    w.hosts.refactors.send(a);
  },
  check(w) {
    const snap = w.snapshots.refactors;
    const s = w.state;

    expect(snap.calls.length, "each-start-reaches-the-host-once").toEqual(s.calls.length);
    expect(snap.phase, "the-phase-follows-the-current-try").toEqual(s.phase);
    expect(snap.preview, "only-the-current-offer-shows-a-preview").toEqual(s.preview);
    expect(snap.group?.split("-")[0] ?? null, "a-late-answer-never-writes-the-group").toEqual(
      s.group
    );
    expect(snap.error, "only-the-current-try-fails").toEqual(s.error);
    expect(snap.restoreError, "a-failed-restore-stays-the-restores").toEqual(s.restoreError);
    expect(snap.previewFailure, "only-an-accept-failure-words-the-preview").toEqual(
      s.preview ? s.error : null
    );
  },
});
