/**
 * Interleaving model (ADR 0143) for the ⌘O dialog's opens (07-8): opens, creates and picks, a
 * Dismiss and edits in any order, with every Host reply held and released late: ok, failed or thrown.
 */
import type { WorkspaceId } from "@polaris/protocol";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import {
  createOpenings,
  type Opened,
  type OpeningClient,
  openingViewOf,
  type Openings,
} from "./opening.ts";

// SAFETY: a model id.
const APP = "app" as WorkspaceId;

const HOSTS = ["alpha", "beta"] as const;

type Outcome = "ok" | "failed" | "thrown";

type Kind = "pick" | "make" | "init" | "show";

/** One open the dialog asked for, and how it went. */
interface Request {
  readonly hostKey: string;
  readonly path: string;
  /** Started while another step was out: it must end at once with nothing. */
  readonly refused: boolean;
  /** A Dismiss came while it was still out. */
  dismissed: boolean;
  settled: boolean;
  result: Opened | null;
  initFailed: boolean;
  showed: boolean;
  shownOk: boolean;
}

interface Call {
  readonly kind: Kind;
  readonly request: Request;
  readonly reply: (outcome: Outcome) => void;
}

interface App {
  readonly openings: Openings;
  readonly calls: Call[];
  readonly requests: Request[];
  notices: number;
  /** The failures a reader should see: one per Host, as the model expects them. */
  expectedError: { readonly hostKey: string; readonly message: string } | null;
  expectedNotices: number;
}

type Act =
  | { readonly op: "open"; readonly hostKey: string }
  | { readonly op: "create"; readonly canInit: boolean }
  | { readonly op: "pick" }
  | { readonly op: "dismiss" }
  | { readonly op: "edit" }
  | { readonly op: "reply"; readonly index: number; readonly outcome: Outcome };

interface Snap {
  readonly busy: boolean;
  readonly inFlight: number;
  readonly landedAfterDismiss: number;
  readonly landedElsewhere: number;
  readonly refusedNotEmpty: number;
  readonly initFailedNotShown: number;
  readonly shownNotLanded: number;
  readonly notices: number;
  readonly expectedNotices: number;
  readonly errorsWrong: number;
}

const FAILED: Readonly<Record<Kind, string | null>> = {
  pick: null,
  make: "Exists",
  init: "No first commit",
  show: "Timeout",
};

const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A reply held until the model releases it. What it should leave behind is noted as it lands,
 * before the openings read it, so a Dismiss or an edit racing it is seen in the same order.
 */
const held = <A>(app: App, kind: Kind, request: Request, ok: A, failed: A) => {
  if (kind === "show") request.showed = true;
  let outcome: Outcome = "ok";

  const promise = new Promise<A>((resolve, reject) => {
    app.calls.push({
      kind,
      request,
      reply: (given) => {
        outcome = given;

        if (given === "thrown") reject(new Error("Lost"));
        else resolve(given === "ok" ? ok : failed);
      },
    });
  });

  const landed = () => expectReply(app, kind, request, outcome);

  void promise.then(landed, landed);

  return promise;
};

const open = (): App => {
  const app: App = {
    openings: createOpenings(() => {
      app.notices += 1;
    }),
    calls: [],
    requests: [],
    notices: 0,
    expectedError: null,
    expectedNotices: 0,
  };

  return app;
};

const clientOf = (app: App, r: Request): OpeningClient => ({
  pick: () => held<string | null>(app, "pick", r, r.path, null),
  make: () => held<string | null>(app, "make", r, null, FAILED.make),
  init: () => held<string | null>(app, "init", r, null, FAILED.init),
  show: () => held(app, "show", r, { workspaceId: APP }, { error: FAILED.show ?? "" }),
});

const request = (app: App, hostKey: string, path: string): Request => {
  const refused = app.openings.get().value !== "idle";

  const r: Request = {
    hostKey,
    path,
    refused,
    dismissed: false,
    settled: false,
    result: null,
    initFailed: false,
    showed: false,
    shownOk: false,
  };

  app.requests.push(r);

  if (!refused) app.expectedError = null;

  return r;
};

const track = (r: Request, promise: Promise<Opened | null>) => {
  void promise.then((result) => {
    r.settled = true;
    r.result = result;
  });
};

const start = (app: App, a: Act) => {
  if (a.op === "open") {
    const r = request(app, a.hostKey, "/code/app");

    track(r, app.openings.open(clientOf(app, r), a.hostKey, r.path));
  } else if (a.op === "create") {
    const r = request(app, "alpha", "/code/new");

    track(r, app.openings.create(clientOf(app, r), "alpha", r.path, a.canInit));
  } else if (a.op === "pick") {
    const r = request(app, "alpha", "/code/picked");

    track(r, app.openings.pick(clientOf(app, r), "alpha"));
  }
};

/** What the reply should leave behind, for a request still in play. */
function expectReply(app: App, kind: Kind, r: Request, outcome: Outcome) {
  if (r.dismissed) return;

  if (outcome === "ok") {
    if (kind === "show") r.shownOk = true;

    return;
  }

  const message = outcome === "thrown" ? "Lost" : FAILED[kind];

  if (kind === "init") {
    r.initFailed = true;
    app.expectedNotices += 1;
  } else if (kind !== "pick" && message !== null)
    app.expectedError = { hostKey: r.hostKey, message };
}

const reply = (app: App, index: number, outcome: Outcome) =>
  app.calls.splice(index, 1)[0]?.reply(outcome);

const count = (requests: ReadonlyArray<Request>, bad: (r: Request) => boolean) =>
  requests.filter(bad).length;

const openingHost = host<App, Act, null, Snap>({
  open,
  async act(app, a) {
    if (a.op === "dismiss") {
      for (const r of app.requests) if (!r.settled) r.dismissed = true;
      app.expectedError = null;
      app.openings.dismiss();
    } else if (a.op === "edit") {
      app.expectedError = null;
      app.openings.edit();
    } else if (a.op === "reply") reply(app, a.index, a.outcome);
    else start(app, a);
    await drain();

    return null;
  },
  observe: (app) => {
    const snapshot = app.openings.get();
    const { requests } = app;

    return {
      busy: snapshot.value !== "idle",
      inFlight: app.calls.length,
      landedAfterDismiss: count(requests, (r) => r.result !== null && r.dismissed),
      landedElsewhere: count(
        requests,
        (r) => r.result !== null && (r.result.hostKey !== r.hostKey || r.result.path !== r.path)
      ),
      refusedNotEmpty: count(requests, (r) => r.refused && (!r.settled || r.result !== null)),
      initFailedNotShown: count(requests, (r) => r.initFailed && !r.dismissed && !r.showed),
      shownNotLanded: count(
        requests,
        (r) => r.shownOk && !r.dismissed && (!r.settled || r.result === null)
      ),
      notices: app.notices,
      expectedNotices: app.expectedNotices,
      errorsWrong: HOSTS.filter((hostKey) => {
        const wanted = app.expectedError?.hostKey === hostKey ? app.expectedError.message : null;

        return openingViewOf(snapshot, hostKey).error !== wanted;
      }).length,
    };
  },
  async close(app) {
    for (const call of app.calls.splice(0)) call.reply("failed");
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
      for (const outcome of ["ok", "failed", "thrown"] as const)
        out.push(choice<Act>({ op: "reply", index, outcome }, 2));

    return out;
  },
  act(w, a) {
    w.hosts.opening.send(a);
  },
  check(w) {
    const snap = w.snapshots.opening;

    expect(snap.landedAfterDismiss, "a-dismissed-open-selects-nothing").toEqual(0);
    expect(snap.landedElsewhere, "an-open-lands-on-its-own-host-and-path").toEqual(0);
    expect(snap.refusedNotEmpty, "a-start-while-busy-ends-at-once-with-nothing").toEqual(0);
    expect(snap.initFailedNotShown, "a-git-init-failure-still-opens-the-folder").toEqual(0);
    expect(snap.shownNotLanded, "a-shown-workspace-lands").toEqual(0);
    expect(snap.notices, "each-git-init-failure-notifies-once").toEqual(snap.expectedNotices);
    expect(snap.errorsWrong, "a-failure-shows-on-its-host-until-edited").toEqual(0);

    if (snap.inFlight === 0) expect(snap.busy, "settled-means-not-busy").toEqual(false);
  },
});
