/**
 * The drawer's tabs against the Host's terminals under interleavings (14-11, ENG-1543): a tab
 * runs, closes and runs again for one key while `terminal.open` answers arrive in any order.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { Result, RequestOutput } from "../../../shared/api.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { closeTab, runInTerminal } from "./actions.ts";
import { drawerKey, getDrawer } from "./store.ts";

const KEYS = ["shell", "handoff:s1"] as const;

type Key = (typeof KEYS)[number];

type Opened = Result<RequestOutput<"terminal.open">>;

interface Pending {
  readonly id: number;
  readonly resolve: (answer: Opened) => void;
  /** The `runInTerminal` waiting on this answer. */
  done: Promise<string | null>;
}

interface App {
  readonly place: { readonly hostKey: string; readonly workspaceId: string };
  readonly pending: Pending[];
  /** Terminals the Host opened and nobody closed. */
  readonly onHost: Set<string>;
  nextId: number;
  answered: Answered | null;
}

type Act =
  | { readonly op: "run"; readonly key: Key }
  | { readonly op: "close"; readonly key: Key }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean };

interface Shown {
  readonly key: string;
  readonly terminalId: string | null;
  readonly status: string;
}

/** The last answer given, and what its `runInTerminal` returned. */
interface Answered {
  readonly id: number;
  readonly returned: string | null;
}

interface Snap {
  readonly tabs: ReadonlyArray<Shown>;
  readonly onHost: ReadonlyArray<string>;
  readonly pending: number;
  readonly answered: Answered | null;
}

let trial = 0;

const terminals = host<App, Act, null, Snap>({
  open() {
    const app: App = {
      place: { hostKey: `tear-terminal-${++trial}`, workspaceId: "ws-1" },
      pending: [],
      onHost: new Set(),
      nextId: 0,
      answered: null,
    };

    const bridge = installFakeBridge();

    bridge.answer(
      "terminal.open",
      () =>
        new Promise<Opened>((resolve) => {
          app.pending.push({ id: ++app.nextId, resolve, done: Promise.resolve(null) });
        })
    );
    bridge.answer("terminal.close", ({ terminalId }) => {
      app.onHost.delete(terminalId);

      return { ok: true, value: null };
    });

    return app;
  },
  async act(app, a) {
    switch (a.op) {
      case "run": {
        const done = runInTerminal(app.place, { key: a.key, title: a.key, cwd: "/w", argv: null });
        const asked = app.pending.at(-1);

        if (asked !== undefined) asked.done = done;
        break;
      }

      case "close":
        closeTab(app.place, a.key);
        break;
      case "answer": {
        const [call] = app.pending.splice(a.index, 1);

        if (call === undefined) break;
        const terminalId = `term-${call.id}`;

        if (a.ok) app.onHost.add(terminalId);
        call.resolve(
          a.ok
            ? // SAFETY: a terminal id is a branded string the Host makes up.
              { ok: true, value: { terminalId } as RequestOutput<"terminal.open"> }
            : { ok: false, error: { code: "Unavailable", message: "no pty" } }
        );
        app.answered = { id: call.id, returned: await call.done };
        break;
      }
    }

    return null;
  },
  observe: (app) => ({
    tabs: getDrawer(drawerKey(app.place.hostKey, app.place.workspaceId)).tabs.map((t) => ({
      key: t.key,
      terminalId: t.terminalId,
      status: t.status.kind,
    })),
    onHost: [...app.onHost].toSorted(),
    pending: app.pending.length,
    answered: app.answered,
  }),
  async close(app) {
    for (const call of app.pending.splice(0)) {
      call.resolve({ ok: false, error: { code: "Unavailable", message: "closed" } });
      await call.done;
    }

    standInBridge(null);
  },
});

interface State {
  /** The tabs the user has, each with the open that must win it: its latest run. */
  tabs: Array<{ key: Key; request: number; status: "opening" | "live" | "failed" }>;
  /** `terminal.open` requests not answered yet, in the host's order. */
  pending: Array<{ id: number; key: Key }>;
  requests: number;
  /** What the last answered request's `runInTerminal` should have returned. */
  returns: Answered | null;
}

const answer = (state: State, index: number, ok: boolean) => {
  const [call] = state.pending.splice(index, 1);

  if (call === undefined) return;
  const tab = state.tabs.find((t) => t.key === call.key && t.request === call.id);

  if (tab !== undefined) tab.status = ok ? "live" : "failed";
  state.returns = { id: call.id, returned: tab !== undefined && ok ? `term-${call.id}` : null };
};

export default test<Act, State, { terminals: typeof terminals }>({
  id: "terminal-drawer-open-close",
  maxSteps: 12,
  hosts: { terminals },
  state: () => ({ tabs: [], pending: [], requests: 0, returns: null }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = KEYS.flatMap((key) => [
      choice<Act>({ op: "run", key }, 3),
      choice<Act>({ op: "close", key }, 2),
    ]);

    for (let index = 0; index < w.snapshots.terminals.pending; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 4));
      out.push(choice<Act>({ op: "answer", index, ok: false }, 1));
    }

    return out;
  },
  act(w, a) {
    const others = w.state.tabs.filter((t) => a.op === "answer" || t.key !== a.key);

    if (a.op === "run") {
      const request = ++w.state.requests;

      w.state.pending.push({ id: request, key: a.key });
      w.state.tabs = [...others, { key: a.key, request, status: "opening" }];
    } else if (a.op === "close") w.state.tabs = others;
    else answer(w.state, a.index, a.ok);

    w.hosts.terminals.send(a);
  },
  check(w) {
    const snap = w.snapshots.terminals;
    const held = snap.tabs.flatMap((t) => (t.terminalId === null ? [] : [t.terminalId]));
    const byKey = (x: Shown, y: Shown) => x.key.localeCompare(y.key);

    expect(snap.tabs.map((t) => t.key).toSorted(), "a-closed-tab-never-reappears").toEqual(
      w.state.tabs.map((t) => t.key).toSorted()
    );
    expect([...snap.tabs].toSorted(byKey), "each-tab-shows-its-latest-open").toEqual(
      w.state.tabs
        .map((t) => ({
          key: t.key,
          terminalId: t.status === "live" ? `term-${t.request}` : null,
          status: t.status,
        }))
        .toSorted(byKey)
    );
    expect(snap.answered, "only-the-latest-open-returns-its-terminal").toEqual(w.state.returns);
    expect(snap.onHost, "every-host-terminal-has-its-tab").toEqual(held.toSorted());
  },
});
