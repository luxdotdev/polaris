/**
 * The rename field (05-2) under interleavings: opens (again at the same place), ↵, edits, Esc,
 * the field unmounting and mounting, and language-server answers in any order.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { LanguageRow } from "../lsp/state.ts";
import {
  cancelRename,
  clearRenames,
  dropRename,
  editRename,
  renameKey,
  submitRename,
} from "./rename.ts";
import { navigationStore, openRename } from "./store.ts";

const FIELD = { key: "file", initial: "answer", left: 10, top: 10, bottom: 30 };

interface Call {
  readonly id: number;
  readonly resolve: (rows: LanguageRow[]) => void;
  done: Promise<void>;
}

interface App {
  readonly calls: Call[];
  /** Which ask each rename that ran answered. */
  readonly ran: number[];
  mounted: boolean;
  nextCall: number;
}

type Act =
  | { readonly op: "open" }
  | { readonly op: "mount" }
  | { readonly op: "unmount" }
  | { readonly op: "edit" }
  | { readonly op: "submit" }
  | { readonly op: "esc" }
  | { readonly op: "answer"; readonly index: number; readonly runnable: boolean };

type Reply = { readonly kind: "asked"; readonly call: number | null } | { readonly kind: "other" };

interface Snap {
  readonly open: boolean;
  readonly mounted: boolean;
  readonly calls: number;
  readonly ran: ReadonlyArray<number>;
}

const currentKey = () => {
  const field = navigationStore.getState().rename;

  return field === null ? null : renameKey(field);
};

const submit = (app: App, key: string): Reply => {
  let asked: Call | null = null;

  const done = submitRename(
    key,
    FIELD.key,
    "renamed",
    {
      lookup: () =>
        new Promise<LanguageRow[]>((resolve) => {
          asked = { id: ++app.nextCall, resolve, done: Promise.resolve() };
        }),
    },
    () => undefined
  );

  if (asked === null) return { kind: "asked", call: null };
  const call: Call = asked;
  call.done = done;
  app.calls.push(call);

  return { kind: "asked", call: call.id };
};

const answer = async (app: App, index: number, runnable: boolean) => {
  const [call] = app.calls.splice(index, 1);

  if (call === undefined) return;
  const run = () => void app.ran.push(call.id);
  call.resolve(runnable ? [{ label: "Rename", detail: "", run }] : []);
  await call.done;
};

/** What the field's form does; it acts only while mounted on an open field. */
const formAct = (app: App, a: Act, key: string): Reply => {
  if (a.op === "edit") editRename(key);

  if (a.op === "esc") cancelRename(key);

  return a.op === "submit" ? submit(app, key) : { kind: "other" };
};

const fields = host<App, Act, Reply, Snap>({
  open() {
    clearRenames();
    navigationStore.setState({ rename: null });

    return { calls: [], ran: [], mounted: true, nextCall: 0 };
  },
  async act(app, a) {
    const key = currentKey();

    switch (a.op) {
      case "open":
        openRename(FIELD);
        break;
      case "mount":
        app.mounted = true;
        break;
      case "unmount":
        // RenameField's Form unmount cleanup.
        if (app.mounted && key !== null) dropRename(key);
        app.mounted = false;
        break;
      case "answer":
        await answer(app, a.index, a.runnable);
        break;
      default:
        if (app.mounted && key !== null) return formAct(app, a, key);
    }

    return { kind: "other" };
  },
  observe: (app) => ({
    open: navigationStore.getState().rename !== null,
    mounted: app.mounted,
    calls: app.calls.length,
    ran: [...app.ran],
  }),
  async close(app) {
    for (const call of app.calls.splice(0)) {
      call.resolve([]);
      await call.done;
    }

    clearRenames();
    navigationStore.setState({ rename: null });
  },
});

interface State {
  open: boolean;
  mounted: boolean;
  phase: "editing" | "asking" | "none";
  /** The one ask whose answer may run a rename: the open field's, while it shows. */
  live: number | null;
  /** The phase the last submit started from, to check it asked. */
  submitted: State["phase"] | null;
  /** Asks not answered yet, in the host's order. */
  calls: number[];
  ran: number[];
}

const reset = (state: State) => {
  state.phase = "editing";
  state.live = null;
};

const formOp = (state: State, op: Act["op"]) => {
  if (op === "esc") {
    state.open = false;
    reset(state);
  }

  if (op === "edit" && state.phase !== "editing") reset(state);

  if (op === "submit") state.submitted = state.phase;
};

const answered = (state: State, call: number, runnable: boolean) => {
  if (call !== state.live) return;

  if (!runnable) {
    state.phase = "none";
    state.live = null;

    return;
  }

  state.ran.push(call);
  state.open = false;
  reset(state);
};

export default test<Act, State, { fields: typeof fields }>({
  id: "editor-rename-field",
  maxSteps: 16,
  hosts: { fields },
  state: () => ({
    open: false,
    mounted: true,
    phase: "editing",
    live: null,
    submitted: null,
    calls: [],
    ran: [],
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "open" }, 2),
      choice<Act>({ op: "mount" }),
      choice<Act>({ op: "unmount" }),
      choice<Act>({ op: "edit" }),
      choice<Act>({ op: "submit" }, 3),
      choice<Act>({ op: "esc" }),
    ];

    for (let index = 0; index < w.snapshots.fields.calls; index++) {
      out.push(choice<Act>({ op: "answer", index, runnable: true }, 3));
      out.push(choice<Act>({ op: "answer", index, runnable: false }, 2));
    }

    return out;
  },
  act(w, a) {
    const s = w.state;
    s.submitted = null;

    // A new field, or the form unmounting, drops whatever the old one was asking.
    if (a.op === "open") {
      s.open = true;
      reset(s);
    } else if (a.op === "unmount") {
      if (s.mounted && s.open) reset(s);
      s.mounted = false;
    } else if (a.op === "mount") s.mounted = true;
    else if (a.op === "answer") {
      const [call] = s.calls.splice(a.index, 1);

      if (call !== undefined) answered(s, call, a.runnable);
    } else if (s.mounted && s.open) formOp(s, a.op);

    w.hosts.fields.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: fields.act only returns Reply values.
    const r = raw as Reply;
    const s = w.state;

    if (r.kind === "asked") {
      const fresh = s.submitted === "editing" || s.submitted === "none";

      expect(r.call !== null, "enter-asks-only-from-editing-or-none").toEqual(fresh);

      if (r.call !== null) {
        s.phase = "asking";
        s.live = r.call;
        s.calls.push(r.call);
      }
    }
  },
  check(w) {
    const snap = w.snapshots.fields;

    expect(snap.open, "the-field-is-open-as-the-user-left-it").toEqual(w.state.open);
    expect(snap.ran, "a-rename-runs-only-for-the-field-currently-asking").toEqual(w.state.ran);
  },
});
