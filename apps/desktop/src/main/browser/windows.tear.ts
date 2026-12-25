/**
 * Interleaving model (ADR 0143) for popped-out Browsers (ADR 0170): popping out, bringing back,
 * closing, showing, tabs, crashes, a removed Host and an archived session in any order, with each
 * window's `closed` event and each new tab's Host answer landing late. The registry and its
 * windows are the real ones; only Electron is faked (`screen.testing.ts`).
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { WorkspaceId } from "@polaris/protocol";
import {
  type BrowserAt,
  type BrowserBounds,
  BrowserTabOpener,
} from "../../shared/browserContract.ts";
import { keyAt } from "./places.ts";
import { type FakeScreen, fakeScreen, sid, wid } from "./screen.testing.ts";

const SESSIONS: ReadonlyArray<BrowserAt> = [
  { hostKey: "mac", sessionId: sid("a") },
  { hostKey: "mac", sessionId: sid("b") },
  { hostKey: "pi", sessionId: sid("c") },
];

const AREA: BrowserBounds = { x: 0, y: 84, width: 800, height: 600 };

const OPENER = BrowserTabOpener.cases.User.make({});

type On = "popOut" | "bringBack" | "userCloses" | "crash" | "reload" | "minimize" | "restore";

type Act =
  | { readonly op: On | "openTab" | "closeTab" | "archive"; readonly at: number }
  | { readonly op: "show" | "hide"; readonly at: number; readonly surface: "output" | "window" }
  | { readonly op: "retireHost"; readonly hostKey: string }
  | { readonly op: "mainReloads" }
  | { readonly op: "answer" | "event"; readonly index: number };

/** The act, and the sessions out the moment it was done. */
interface Reply {
  readonly act: Act;
  readonly out: ReadonlyArray<string>;
}

interface App {
  readonly screen: FakeScreen;
  /** The Host's answers to first tabs, held until the model lands them. */
  readonly answers: Array<() => void>;
}

interface Win {
  readonly session: string | null;
}

interface Snap {
  readonly windows: ReadonlyArray<Win>;
  /** The sessions the registry says are out. */
  readonly out: ReadonlyArray<string>;
  readonly tabs: ReadonlyArray<{
    readonly session: string;
    readonly tabId: string;
    readonly active: boolean;
    /** The live window it is in: null when the page is lost, undefined with no view. */
    readonly on: Win | null | undefined;
    readonly visible: boolean;
  }>;
  readonly views: number;
  readonly claims: ReadonlyArray<string>;
  readonly answers: number;
  readonly events: number;
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

const at = (index: number): BrowserAt => {
  const session = SESSIONS[index];

  if (session === undefined) throw new Error(`no session ${index}`);

  return session;
};

const land = (waiting: Array<() => void>, index: number) => waiting.splice(index, 1)[0]?.();

const onWindow = (screen: FakeScreen, op: On, session: BrowserAt) => {
  const events = screen.eventsOf(session);

  switch (op) {
    case "popOut":
      return screen.popOut(session, wid("w"));
    case "bringBack":
      return screen.registry.bringBack(session);
    case "userCloses":
      return screen.userCloses(session);
    case "crash":
      return events?.crashed();
    case "reload":
      return events?.loading();
    case "minimize":
      return events?.visible(false);
    case "restore":
      return events?.visible(true);
  }
};

const onTabs = (screen: FakeScreen, op: "openTab" | "closeTab" | "archive", session: BrowserAt) => {
  const { hostKey, sessionId } = session;
  const active = screen.registry.sessionTabs(hostKey, sessionId).activeTabId;

  if (op === "archive") screen.registry.forget(hostKey, [sessionId]);
  else if (op === "closeTab") {
    if (active !== null) screen.registry.closeTab(hostKey, sessionId, active);
  } else
    void screen.registry
      .openTab({ ...session, url: "localhost:3000", openedBy: OPENER })
      // A full session refuses; nothing here depends on it.
      .catch(() => undefined);
};

const run = ({ screen, answers }: App, act: Act) => {
  switch (act.op) {
    case "openTab":
    case "closeTab":
    case "archive":
      return onTabs(screen, act.op, at(act.at));
    case "show":
      return screen.registry.show(at(act.at).hostKey, at(act.at).sessionId, AREA, act.surface);
    case "hide":
      return screen.registry.hide(at(act.at).hostKey, at(act.at).sessionId, act.surface);
    case "retireHost":
      return screen.registry.bringBackWhere((one) => one.hostKey === act.hostKey);
    case "mainReloads":
      return screen.registry.outputGone();
    case "answer":
      return land(answers, act.index);
    case "event":
      return land(screen.late, act.index);
    default:
      return onWindow(screen, act.op, at(act.at));
  }
};

const outNow = ({ screen }: App) => {
  let out: ReadonlyArray<string> = [];

  screen.registry.subscribeWindows((windows) => {
    out = windows.map(keyAt);
  })();

  return out;
};

const observed = (app: App): Snap => {
  const { screen, answers } = app;

  return {
    windows: screen.open().map(({ session }) => ({ session })),
    out: outNow(app),
    tabs: SESSIONS.flatMap((session) => {
      const { tabs, activeTabId } = screen.registry.sessionTabs(session.hostKey, session.sessionId);

      return tabs.map(({ tabId }) => {
        const view = screen.views.get(tabId);
        const on = view?.on;

        return {
          session: keyAt(session),
          tabId,
          active: tabId === activeTabId,
          on: on === null || on === undefined ? on : { session: on.session },
          visible: view?.visible ?? false,
        };
      });
    }),
    views: screen.views.size,
    claims: [...screen.claims],
    answers: answers.length,
    events: screen.late.length,
  };
};

const appHost = host<App, Act, Reply, Snap>({
  open: () => {
    const answers: Array<() => void> = [];

    const screen = fakeScreen({
      workspaceOf: () =>
        new Promise<WorkspaceId>((resolve) => answers.push(() => resolve(wid("w")))),
    });

    return { screen, answers };
  },
  act: async (app, act) => {
    run(app, act);
    const out = outNow(app);

    await settle();

    return { act, out };
  },
  observe: observed,
  close: async () => undefined,
});

/** The checks read the snapshots alone. */
type State = Record<string, never>;

const SURFACES = ["output", "window"] as const;

export default test<Act, State, { app: typeof appHost }>({
  id: "browser-windows",
  maxSteps: 24,
  concurrency: 2,
  hosts: { app: appHost },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const { answers, events } = w.snapshots.app;

    const out: Choice<Act>[] = SESSIONS.flatMap((_, session) => [
      choice<Act>({ op: "openTab", at: session }, 3),
      choice<Act>({ op: "popOut", at: session }, 4),
      choice<Act>({ op: "bringBack", at: session }, 2),
      choice<Act>({ op: "userCloses", at: session }, 2),
      choice<Act>({ op: "crash", at: session }),
      choice<Act>({ op: "reload", at: session }),
      choice<Act>({ op: "minimize", at: session }),
      choice<Act>({ op: "restore", at: session }),
      choice<Act>({ op: "closeTab", at: session }),
      choice<Act>({ op: "archive", at: session }),
      ...SURFACES.flatMap((surface) => [
        choice<Act>({ op: "show", at: session, surface }, 2),
        choice<Act>({ op: "hide", at: session, surface }),
      ]),
    ]);

    out.push(choice<Act>({ op: "mainReloads" }));

    for (const hostKey of ["mac", "pi"]) out.push(choice<Act>({ op: "retireHost", hostKey }));

    for (let index = 0; index < answers; index++) out.push(choice<Act>({ op: "answer", index }, 4));

    for (let index = 0; index < events; index++) out.push(choice<Act>({ op: "event", index }, 3));

    return out;
  },
  act(w, a) {
    w.hosts.app.send(a);
  },
  reply(_w, _sent, raw) {
    // SAFETY: appHost.act only returns Reply values.
    const { act, out } = raw as Reply;

    if (act.op === "archive")
      expect(out.includes(keyAt(at(act.at))), "an-archived-session-has-no-window").toEqual(false);

    if (act.op === "retireHost")
      expect(
        SESSIONS.filter((one) => one.hostKey === act.hostKey && out.includes(keyAt(one))),
        "a-removed-host-has-no-window"
      ).toEqual([]);
  },
  check(w) {
    const { windows, out, tabs, views, claims } = w.snapshots.app;
    const open = windows.flatMap(({ session }) => (session === null ? [] : [session]));

    expect(open.toSorted(), "one-window-per-popped-out-session").toEqual(out.toSorted());

    for (const { session, on, visible, active } of tabs) {
      if (on === undefined) continue;
      expect(on, "a-view-is-in-its-sessions-window").toEqual({
        session: out.includes(session) ? session : null,
      });

      if (visible) expect(active, "only-the-active-tab-is-drawn").toEqual(true);
    }

    expect(views, "no-view-outlives-its-tab").toEqual(
      tabs.filter(({ on }) => on !== undefined).length
    );

    for (const { session } of windows) {
      const drawn = tabs.filter(
        ({ on, visible }) => visible && on !== undefined && on !== null && on.session === session
      );

      expect(drawn.length <= 1, "one-page-per-window").toEqual(true);

      for (const tab of drawn)
        expect(
          claims.includes(tab.session) || session !== null,
          "what-output-draws-is-claimed"
        ).toEqual(true);
    }

    // Output shows one session; every other claim belongs to a window.
    expect(
      claims.filter((session) => !out.includes(session)).length <= 1,
      "a-claim-is-on-screen"
    ).toEqual(true);
  },
});
