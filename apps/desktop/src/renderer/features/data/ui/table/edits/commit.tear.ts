/**
 * A Table tab's commit (03-4) under interleavings: ⌘S, "Commit to …" clicked twice in one round
 * (also after Cancel), Discard, new edits, the tab closing, and the Host's answers in any order:
 * written, refused, conflicted, or the IPC call itself rejecting.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { DataEditConflict, DataWriteResult } from "@polaris/protocol";
import type { CommitEditsInput, DataApi } from "../../../data/api.ts";
import { fixtureDataApi } from "../../../preview/fixtureApi.ts";
import { FIXTURE_SESSIONS, FIXTURE_SOURCES } from "../../../preview/fixtures.ts";
import { type CommitTarget, cancelCommit, confirmCommit, requestCommit } from "./commit.ts";
import { clearCommits, commitOf } from "./commitFlow.ts";
import { discardEdits, dropTab, editsKey, editsOf, editsStore, stageEdit } from "./store.ts";

const at = { hostKey: "local", sessionId: FIXTURE_SESSIONS.overdue.id };

const remote = FIXTURE_SOURCES.find((s) => s.locality === "remote" && s.access === "approved");

const KEY = editsKey(at, "t");

type Outcome = "ok" | "fail" | "conflict" | "throw";

const OUTCOMES: ReadonlyArray<Outcome> = ["ok", "fail", "conflict", "throw"];

interface Call {
  readonly settle: (outcome: Outcome) => void;
  done: Promise<void>;
}

interface App {
  readonly api: DataApi;
  readonly calls: Call[];
  sent: number;
  row: number;
}

type Act =
  | { readonly op: "stage" }
  | { readonly op: "request" }
  | { readonly op: "confirmTwice" }
  | { readonly op: "cancel" }
  | { readonly op: "discard" }
  | { readonly op: "close" }
  | { readonly op: "answer"; readonly index: number; readonly outcome: Outcome };

interface Snap {
  readonly phase: string;
  readonly calls: number;
  readonly sent: number;
  readonly open: boolean;
}

const target = (): CommitTarget => {
  if (remote === undefined) throw new Error("no approved remote fixture source");

  return {
    at,
    tabId: "t",
    source: remote,
    table: { schema: "public", name: "invoices" },
    primaryKey: ["id"],
    shown: () => true,
  };
};

const fake = (app: Omit<App, "api">): DataApi => ({
  ...fixtureDataApi(),
  commitEdits: (_at, input) =>
    new Promise((resolve, reject) => {
      app.sent++;
      app.calls.push({
        settle: (outcome) => {
          if (outcome === "throw") return reject(new Error("IPC channel closed"));
          resolve(answerOf(input, outcome));
        },
        done: Promise.resolve(),
      });
    }),
});

const answerOf = (
  input: CommitEditsInput,
  outcome: Exclude<Outcome, "throw">
): Awaited<ReturnType<NonNullable<DataApi["commitEdits"]>>> => {
  if (outcome === "ok")
    return {
      ok: true,
      value: new DataWriteResult({ queryId: "q", affected: input.edits.length, elapsedMs: 1 }),
    };

  if (outcome === "fail")
    return { ok: false, error: { code: "E-DATA-SQL", message: "no", fix: "Try again." } };

  const conflicts = input.edits.map((e) =>
    DataEditConflict.cases.Changed.make({ key: e.key, column: e.column, value: "void" })
  );

  return {
    ok: false,
    error: { code: "E-DATA-CONFLICT", message: "changed", fix: "Answer each.", conflicts },
  };
};

const tabs = host<App, Act, null, Snap>({
  open() {
    clearCommits();
    editsStore.setState({ tabs: {}, closing: null });
    const counts: Omit<App, "api"> = { calls: [], sent: 0, row: 0 };

    // The fake counts on the same object the host reads.
    return Object.assign(counts, { api: fake(counts) });
  },
  async act(app, a) {
    switch (a.op) {
      case "stage":
        stageEdit(at, "t", { key: [++app.row], column: "status", before: "open", value: "paid" });
        break;
      case "request":
        void requestCommit(app.api, target());
        break;
      case "confirmTwice": {
        // Two clicks on "Commit to …" before the card closes, even one that lands after Cancel.
        const first = confirmCommit(app.api, target());
        const second = confirmCommit(app.api, target());
        const call = app.calls.at(-1);

        if (call !== undefined) call.done = Promise.all([first, second]).then(() => undefined);
        break;
      }

      case "cancel":
        cancelCommit(at, "t");
        break;
      case "discard":
        discardEdits(at, "t");
        break;
      case "close":
        dropTab(at, "t");
        break;
      case "answer": {
        const [call] = app.calls.splice(a.index, 1);

        if (call === undefined) break;
        call.settle(a.outcome);
        await call.done;

        for (let i = 0; i < 4; i++) await Promise.resolve();
        break;
      }
    }

    return null;
  },
  observe: (app) => ({
    phase: String(commitOf(KEY).value),
    calls: app.calls.length,
    sent: app.sent,
    open: editsStore.getState().tabs[KEY] !== undefined,
  }),
  async close(app) {
    for (const call of app.calls.splice(0)) {
      call.settle("fail");
      await call.done;
    }

    for (let i = 0; i < 4; i++) await Promise.resolve();

    clearCommits();
    editsStore.setState({ tabs: {}, closing: null });
  },
});

interface State {
  phase: "idle" | "confirming" | "committing" | "failed" | "committed";
  /** The tab's edits are open (staged since the last close). */
  open: boolean;
  staged: number;
  /** Commits on their way, in the host's order; only the last one's answer counts. */
  calls: number;
  /** What the commit on its way sent. */
  sending: number;
  sent: number;
  /** A conflict marked staged cells: nothing commits until they are answered (or dropped). */
  conflicts: boolean;
}

const start = (s: State) => {
  s.phase = "committing";
  s.calls++;
  s.sent++;
  s.sending = s.staged;
};

const settled = (s: State, outcome: Outcome) => {
  if (s.phase !== "committing") return;

  if (outcome === "conflict") {
    s.phase = "idle";
    s.conflicts = true;

    return;
  }

  s.phase = outcome === "ok" ? "committed" : "failed";

  if (outcome === "ok") s.staged -= s.sending;
};

const isIdle = (s: State) => s.phase === "idle" || s.phase === "failed" || s.phase === "committed";

const stageModel = (s: State) => {
  s.open = true;
  s.staged++;

  if (s.phase === "failed" || s.phase === "committed") s.phase = "idle";
};

const requestModel = (s: State) => {
  if (!isIdle(s) || s.conflicts) return;

  // Two rows or more on a remote source confirm first; one commits at once.
  if (s.staged > 1) s.phase = "confirming";
  else if (s.staged === 1) start(s);
};

const closeModel = (s: State) => {
  s.open = false;
  s.staged = 0;
  s.phase = "idle";
  s.conflicts = false;
};

/** Only the open confirm sends; with nothing it could send, it cancels instead. */
const confirmModel = (s: State) => {
  if (s.phase !== "confirming") return;

  if (s.staged === 0 || s.conflicts) s.phase = "idle";
  else start(s);
};

/** Discard drops everything staged, except while a commit is on its way. */
const discardModel = (s: State) => {
  if (s.phase === "committing") return;
  s.open = true;
  s.staged = 0;
  s.conflicts = false;

  if (s.phase === "failed" || s.phase === "committed") s.phase = "idle";
};

const answerModel = (s: State, index: number, outcome: Outcome) => {
  s.calls--;

  // Only the answer to the commit on its way counts; a closed tab's is dropped.
  if (index === s.calls) settled(s, outcome);
};

const modelAct = (s: State, a: Act) => {
  if (a.op === "stage") stageModel(s);
  else if (a.op === "request") requestModel(s);
  else if (a.op === "confirmTwice") confirmModel(s);
  else if (a.op === "cancel" && s.phase === "confirming") s.phase = "idle";
  else if (a.op === "discard") discardModel(s);
  else if (a.op === "close") closeModel(s);
  else if (a.op === "answer") answerModel(s, a.index, a.outcome);
};

export default test<Act, State, { tabs: typeof tabs }>({
  id: "data-table-commit",
  maxSteps: 14,
  hosts: { tabs },
  state: () => ({
    phase: "idle",
    open: false,
    staged: 0,
    calls: 0,
    sending: 0,
    sent: 0,
    conflicts: false,
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "stage" }, 3),
      choice<Act>({ op: "request" }, 3),
      choice<Act>({ op: "confirmTwice" }, 3),
      choice<Act>({ op: "cancel" }),
      choice<Act>({ op: "discard" }),
      choice<Act>({ op: "close" }),
    ];

    for (let index = 0; index < w.snapshots.tabs.calls; index++)
      for (const outcome of OUTCOMES) out.push(choice<Act>({ op: "answer", index, outcome }));

    return out;
  },
  act(w, a) {
    modelAct(w.state, a);
    w.hosts.tabs.send(a);
  },
  check(w) {
    const snap = w.snapshots.tabs;

    expect(snap.sent, "one-commit-sent-per-click-run").toEqual(w.state.sent);
    expect(snap.phase, "the-commit-is-where-the-user-left-it").toEqual(w.state.phase);
    expect(editsOf(at, "t").staged.cells.size, "staged-cells").toEqual(w.state.staged);
    expect(snap.open, "a-closed-tab-stays-closed").toEqual(w.state.open);
  },
});
