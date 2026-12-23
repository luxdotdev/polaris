/**
 * Model (ADR 0143) for reading archived sessions (ENG-838): sessions are chosen, archived and
 * unarchived in any order, and an archived one is on stage only when it was chosen as archived.
 */
import { SessionId, type SessionState } from "@polaris/protocol";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { createStore, type StoreApi } from "zustand/vanilla";
import { type AppState, initialState } from "../store/store.ts";
import { hostModel, hostView } from "./fixtures.testing.ts";
import { createNavigation, type Navigation } from "./navigation.ts";

const IDS = ["a", "b", "c"] as const;

type Id = (typeof IDS)[number];

type Act =
  | { readonly op: "open"; readonly id: Id }
  | { readonly op: "archive"; readonly id: Id }
  | { readonly op: "unarchive"; readonly id: Id }
  | { readonly op: "back" }
  | { readonly op: "forward" };

interface App {
  readonly app: StoreApi<AppState>;
  readonly nav: Navigation;
  readonly archived: Set<Id>;
  /** The session last opened, and whether it may still be read once archived. */
  chosen: { readonly id: Id; readonly reads: boolean } | null;
}

interface Snap {
  readonly shown: string | null;
  readonly archived: ReadonlyArray<string>;
  readonly chosen: { readonly id: string; readonly reads: boolean } | null;
}

const models = (archived: ReadonlySet<Id>) => {
  const state = (id: Id): SessionState => (archived.has(id) ? "archived" : "idle");

  return { local: hostModel([{ id: "w", sessions: IDS.map((id) => ({ id, state: state(id) })) }]) };
};

/** What the last move leaves open; Back and Forward open what they land on. */
const step = (m: App, a: Act) => {
  if (a.op === "back" || a.op === "forward") {
    m.nav.actions[a.op]();
    const id = IDS.find((known) => known === m.nav.store.getState().sessionId);

    if (id !== undefined && id !== m.chosen?.id) m.chosen = { id, reads: m.archived.has(id) };

    return;
  }

  if (a.op === "open") {
    m.chosen = { id: a.id, reads: m.archived.has(a.id) };
    m.nav.actions.selectSession({ hostKey: "local", sessionId: SessionId.make(a.id) });

    return;
  }

  if (a.op === "archive") m.archived.add(a.id);

  if (a.op === "unarchive") {
    m.archived.delete(a.id);

    if (m.chosen?.id === a.id) m.chosen = { id: a.id, reads: false };
  }

  m.app.setState({ hostModels: models(m.archived) });
};

const navHost = host<App, Act, null, Snap>({
  open: () => {
    const app = createStore<AppState>(() => ({
      ...initialState,
      hosts: [hostView("local")],
      hostModels: models(new Set()),
    }));

    return {
      app,
      nav: createNavigation({ app, storage: null }),
      archived: new Set(),
      chosen: null,
    };
  },
  async act(m, a) {
    step(m, a);

    return null;
  },
  observe: (m) => ({
    shown: m.nav.current().sessionId,
    archived: [...m.archived],
    chosen: m.chosen,
  }),
  async close(m) {
    m.nav.dispose();
  },
});

export default test<Act, null, { nav: typeof navHost }>({
  id: "navigation-archived",
  maxSteps: 16,
  concurrency: 2,
  hosts: { nav: navHost },
  state: () => null,
  choices: (): Choice<Act>[] => [
    ...IDS.flatMap((id) => [
      choice<Act>({ op: "open", id }, 3),
      choice<Act>({ op: "archive", id }, 2),
      choice<Act>({ op: "unarchive", id }, 1),
    ]),
    choice<Act>({ op: "back" }, 2),
    choice<Act>({ op: "forward" }, 1),
  ],
  act(w, a) {
    w.hosts.nav.send(a);
  },
  check(w) {
    const { shown, archived, chosen } = w.snapshots.nav;
    const readable = chosen !== null && (chosen.reads || !archived.includes(chosen.id));

    if (readable) expect(shown, "the-chosen-session-is-shown").toEqual(chosen.id);
    else if (shown !== null)
      expect(archived.includes(shown), "no-archived-session-shows-unchosen").toEqual(false);
  },
});
