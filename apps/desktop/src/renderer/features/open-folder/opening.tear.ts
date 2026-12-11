/**
 * Interleaving model (ADR 0143) for the ⌘O dialog's opens (07-8): opens, creates and picks, a
 * Dismiss and edits in any order, with every Host reply held and released late, ok or failed.
 */
import type { WorkspaceId } from "@polaris/protocol";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { createOpenings, type Opened, type OpeningClient, type Openings } from "./opening.ts";

// SAFETY: a model id.
const APP = "app" as WorkspaceId;

interface Call {
  readonly reply: (ok: boolean) => void;
}

/** One open the dialog asked for, and how it ended. */
interface Request {
  /** A Dismiss came while it was still out. */
  dismissed: boolean;
  settled: boolean;
  result: Opened | null;
}

interface App {
  readonly openings: Openings;
  readonly calls: Call[];
  readonly requests: Request[];
  notices: number;
}

type Act =
  | { readonly op: "open"; readonly hostKey: string }
  | { readonly op: "create"; readonly canInit: boolean }
  | { readonly op: "pick" }
  | { readonly op: "dismiss" }
  | { readonly op: "edit" }
  | { readonly op: "reply"; readonly index: number; readonly ok: boolean };

interface Snap {
  readonly busy: boolean;
  readonly inFlight: number;
  readonly landed: number;
  readonly landedAfterDismiss: number;
  readonly started: number;
}

const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

const held = <A>(app: App, ok: A, failed: A) =>
  new Promise<A>((resolve) => {
    app.calls.push({ reply: (yes) => resolve(yes ? ok : failed) });
  });

const open = (): App => {
  const app: App = {
    openings: createOpenings(() => {
      app.notices += 1;
    }),
    calls: [],
    requests: [],
    notices: 0,
  };

  return app;
};

const clientOf = (app: App): OpeningClient => ({
  pick: () => held<string | null>(app, "/code/app", null),
  make: () => held<string | null>(app, null, "Exists"),
  init: () => held<string | null>(app, null, "No first commit"),
  show: () => held(app, { workspaceId: APP }, { error: "Timeout" }),
});

const track = (app: App, promise: Promise<Opened | null>) => {
  const request: Request = { dismissed: false, settled: false, result: null };

  app.requests.push(request);
  void promise.then((result) => {
    request.settled = true;
    request.result = result;
  });
};

const start = (app: App, a: Act) => {
  const client = clientOf(app);

  if (a.op === "open") track(app, app.openings.open(client, a.hostKey, "/code/app"));
  else if (a.op === "create")
    track(app, app.openings.create(client, "alpha", "/code/new", a.canInit));
  else if (a.op === "pick") track(app, app.openings.pick(client, "alpha"));
};

const openingHost = host<App, Act, null, Snap>({
  open,
  async act(app, a) {
    if (a.op === "dismiss") {
      for (const request of app.requests) if (!request.settled) request.dismissed = true;
      app.openings.dismiss();
    } else if (a.op === "edit") app.openings.edit();
    else if (a.op === "reply") app.calls.splice(a.index, 1)[0]?.reply(a.ok);
    else start(app, a);
    await drain();

    return null;
  },
  observe: (app) => {
    const landed = app.requests.filter((r) => r.result !== null);

    return {
      busy: app.openings.get().value !== "idle",
      inFlight: app.calls.length,
      landed: landed.length,
      landedAfterDismiss: landed.filter((r) => r.dismissed).length,
      started: app.requests.length,
    };
  },
  async close(app) {
    for (const call of app.calls.splice(0)) call.reply(false);
    await drain();
  },
});

export default test<Act, null, { opening: typeof openingHost }>({
  id: "open-folder-openings",
  maxSteps: 14,
  concurrency: 2,
  hosts: { opening: openingHost },
  state: () => null,
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "open", hostKey: "alpha" }, 2),
      choice<Act>({ op: "open", hostKey: "beta" }, 2),
      choice<Act>({ op: "create", canInit: true }, 2),
      choice<Act>({ op: "create", canInit: false }, 1),
      choice<Act>({ op: "pick" }, 2),
      choice<Act>({ op: "dismiss" }, 2),
      choice<Act>({ op: "edit" }, 1),
    ];

    for (let index = 0; index < w.snapshots.opening.inFlight; index++)
      for (const ok of [true, false]) out.push(choice<Act>({ op: "reply", index, ok }, 3));

    return out;
  },
  act(w, a) {
    w.hosts.opening.send(a);
  },
  check(w) {
    const snap = w.snapshots.opening;

    expect(snap.landedAfterDismiss, "a-dismissed-open-selects-nothing").toEqual(0);
    expect(snap.landed <= snap.started, "each-open-lands-at-most-once").toEqual(true);

    if (snap.inFlight === 0) expect(snap.busy, "settled-means-not-busy").toEqual(false);
  },
});
