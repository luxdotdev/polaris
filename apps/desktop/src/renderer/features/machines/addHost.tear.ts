/**
 * "Add a host" under interleavings (06-14, ENG-1611): opens, picks, adds, Cancel or leaving the
 * page, and `machines.add` answers arriving in any order. Only the latest add, never closed, opens.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { RequestOutput, Result } from "../../../shared/api.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import {
  addHost,
  addHostStore,
  closeAddHost,
  openAddHost,
  pickHost,
  resetAddHost,
} from "./addHost.ts";

type Added = Result<RequestOutput<"machines.add">>;

interface Pending {
  readonly id: number;
  readonly resolve: (answer: Added) => void;
}

interface App {
  readonly pending: Pending[];
  nextId: number;
}

type Act =
  | { readonly op: "open" }
  | { readonly op: "add" }
  | { readonly op: "close" }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean };

interface Snap {
  readonly step: string;
  readonly added: string | null;
  readonly pending: number;
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const adder = host<App, Act, null, Snap>({
  open() {
    resetAddHost();
    const app: App = { pending: [], nextId: 0 };
    const bridge = installFakeBridge();

    bridge.answer(
      "machines.add",
      () =>
        new Promise<Added>((resolve) => {
          app.pending.push({ id: ++app.nextId, resolve });
        })
    );

    return app;
  },
  async act(app, a) {
    switch (a.op) {
      case "open":
        openAddHost();
        break;
      case "add":
        // A pick then Add host, as one press: the walk covers a pick while adding.
        pickHost({ kind: "ssh", alias: "studio" });
        addHost({
          picked: { kind: "ssh", alias: "studio" },
          label: "",
          colour: null,
          forwardAgent: false,
        });
        break;
      case "close":
        closeAddHost();
        break;
      case "answer": {
        const [call] = app.pending.splice(a.index, 1);

        call?.resolve(
          a.ok
            ? { ok: true, value: { key: `host-${call.id}` } }
            : { ok: false, error: { code: "Unavailable", message: "no route" } }
        );
        break;
      }
    }

    await settle();

    return null;
  },
  observe: (app) => {
    const snap = addHostStore.get("add-host");

    return {
      step: String(snap.value),
      added: snap.context.added?.key ?? null,
      pending: app.pending.length,
    };
  },
  async close(app) {
    for (const call of app.pending.splice(0))
      call.resolve({ ok: false, error: { code: "Unavailable", message: "closed" } });
    await settle();
    resetAddHost();
    standInBridge(null);
  },
});

interface State {
  step: "closed" | "choosing" | "adding" | "added";
  /** The request whose answer may land, while adding. */
  current: number | null;
  added: string | null;
  pending: number[];
  requests: number;
}

const toChoosing = (s: State) => {
  s.step = "choosing";
  s.added = null;
  s.current = null;
};

const answer = (s: State, index: number, ok: boolean) => {
  const [id] = s.pending.splice(index, 1);

  if (id === undefined || s.step !== "adding" || s.current !== id) return;
  s.current = null;

  if (ok) {
    s.step = "added";
    s.added = `host-${id}`;
  } else s.step = "choosing";
};

const step = (s: State, a: Act) => {
  switch (a.op) {
    case "open":
      if (s.step === "closed" || s.step === "added") toChoosing(s);
      break;
    case "add":
      if (s.step !== "choosing") break;
      s.step = "adding";
      s.current = ++s.requests;
      s.pending.push(s.current);
      break;
    case "close":
      Object.assign(s, { step: "closed", current: null, added: null });
      break;
    case "answer":
      answer(s, a.index, a.ok);
  }
};

export default test<Act, State, { adder: typeof adder }>({
  id: "add-host-cancel-and-replies",
  maxSteps: 16,
  hosts: { adder },
  state: () => ({
    step: "closed",
    current: null,
    added: null,
    pending: [],
    requests: 0,
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "open" }, 3),
      choice<Act>({ op: "add" }, 3),
      choice<Act>({ op: "close" }, 2),
    ];

    for (let index = 0; index < w.snapshots.adder.pending; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 2));
      out.push(choice<Act>({ op: "answer", index, ok: false }, 1));
    }

    return out;
  },
  act(w, a) {
    step(w.state, a);
    w.hosts.adder.send(a);
  },
  check(w) {
    const snap = w.snapshots.adder;

    expect(snap.step, "the-form-is-where-the-user-left-it").toEqual(w.state.step);
    expect(snap.added, "only-the-latest-unclosed-add-opens-its-host").toEqual(w.state.added);
    expect(snap.pending, "every-add-sent-one-request").toEqual(w.state.pending.length);
  },
});
