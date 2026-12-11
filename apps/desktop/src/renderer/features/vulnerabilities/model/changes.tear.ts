/**
 * Tear model for record dismiss/reopen interleavings (15-8, ENG-1524, ADR 0143): concurrent
 * proposal accept vs dismiss menu submit, double clicks on Reopen, selection changes mid-flight,
 * out-of-order Daemon replies, and feed status updates arriving while a command is pending.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import {
  type Vulnerability,
  VulnerabilityId,
  type VulnerabilityStatus,
  WorkspaceId,
} from "@polaris/protocol";
import { Option } from "effect";
import type { Result } from "../../../../shared/api.ts";
import { fixtureVulnerabilities, patchVulnerability } from "../preview/records.ts";
import {
  AlertView,
  type ChangeAction,
  createRecordChangesStore,
  detailActionViewOf,
  type RecordChangesStore,
} from "./changes.ts";

const RECORDS = ["V-1", "V-7"] as const;

type Rec = (typeof RECORDS)[number];

const AT = { hostKey: "local", workspaceId: WorkspaceId.make("w-parcelbox") };

const idOf = (r: Rec) => VulnerabilityId.make(r);

interface Call {
  readonly id: number;
  readonly rec: Rec;
  readonly action: ChangeAction;
  readonly resolve: (result: Result<Vulnerability>) => void;
  readonly done: Promise<unknown>;
}

interface App {
  readonly store: RecordChangesStore;
  readonly calls: Call[];
  selected: Rec;
  menuOpen: boolean;
  readonly statuses: Record<Rec, VulnerabilityStatus>;
  nextCall: number;
}

type Act =
  | { readonly op: "dismiss-menu"; readonly rec: Rec }
  | { readonly op: "accept-proposal"; readonly rec: Rec }
  | { readonly op: "reopen"; readonly rec: Rec }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean }
  | { readonly op: "select"; readonly rec: Rec }
  | { readonly op: "toggle-menu" }
  | { readonly op: "feed-status"; readonly rec: Rec; readonly status: VulnerabilityStatus }
  | { readonly op: "reset"; readonly rec: Rec };

interface RecSnap {
  readonly state: "idle" | "pending" | "done" | "failed";
  readonly errorAction: ChangeAction | null;
  readonly errorMessage: string | null;
  readonly status: VulnerabilityStatus;
  readonly alertTag: "None" | "InMenu" | "UnderActions";
  readonly alertMessage: string | null;
  readonly pending: boolean;
}

interface Snap {
  readonly selected: Rec;
  readonly menuOpen: boolean;
  readonly records: Readonly<Record<Rec, RecSnap>>;
  readonly inFlight: ReadonlyArray<{
    readonly id: number;
    readonly rec: Rec;
    readonly action: ChangeAction;
  }>;
}

const snapOf = (app: App, rec: Rec): RecSnap => {
  const s = app.store.get(AT, idOf(rec));
  const failure = Option.getOrNull(s.context.error);
  const status = app.statuses[rec];
  const menuOpen = app.selected === rec && app.menuOpen;

  const view = detailActionViewOf({
    state: s.value,
    failure,
    status,
    hasProposal: status === "open",
    menuOpen,
  });

  const alertMessage = AlertView.$match(view.alert, {
    None: () => null,
    InMenu: ({ message }) => message,
    UnderActions: ({ message }) => message,
  });

  return {
    state: s.value,
    errorAction: failure?.action ?? null,
    errorMessage: failure?.message ?? null,
    status,
    alertTag: view.alert._tag,
    alertMessage,
    pending: view.pending,
  };
};

const SAMPLE = fixtureVulnerabilities(1_700_000_000_000)[0]!;

const stubVulnerability = (rec: Rec, status: VulnerabilityStatus): Vulnerability =>
  patchVulnerability(SAMPLE, { id: idOf(rec), status });

const startCall = (app: App, rec: Rec, action: ChangeAction) => {
  let call: number | null = null;
  let resolve: (result: Result<Vulnerability>) => void = () => undefined;

  const task =
    action === "dismiss"
      ? app.store.dismiss(
          {
            dismiss: () => {
              call = ++app.nextCall;

              return new Promise((r) => {
                resolve = r;
              });
            },
          },
          AT,
          idOf(rec),
          "false-positive",
          null
        )
      : app.store.reopen(
          {
            reopen: () => {
              call = ++app.nextCall;

              return new Promise((r) => {
                resolve = r;
              });
            },
          },
          AT,
          idOf(rec)
        );

  if (call !== null) app.calls.push({ id: call, rec, action, resolve, done: task });

  return call;
};

const answerCall = async (app: App, index: number, ok: boolean) => {
  const [call] = app.calls.splice(index, 1);

  if (call === undefined) return;
  const nextStatus: VulnerabilityStatus = call.action === "dismiss" ? "dismissed" : "open";

  call.resolve(
    ok
      ? { ok: true, value: stubVulnerability(call.rec, nextStatus) }
      : { ok: false, error: { code: "Conflict", message: `Refused ${call.action} on ${call.rec}` } }
  );
  await call.done;

  if (ok) app.statuses[call.rec] = nextStatus;
};

const changesHost = host<App, Act, null, Snap>({
  open: () => ({
    store: createRecordChangesStore(),
    calls: [],
    selected: "V-1",
    menuOpen: false,
    statuses: { "V-1": "open", "V-7": "open" },
    nextCall: 0,
  }),
  async act(app, a) {
    switch (a.op) {
      case "dismiss-menu":
      case "accept-proposal":
        startCall(app, a.rec, "dismiss");
        break;
      case "reopen":
        startCall(app, a.rec, "reopen");
        break;
      case "answer":
        await answerCall(app, a.index, a.ok);
        break;
      case "select":
        app.selected = a.rec;
        app.menuOpen = false;
        break;
      case "toggle-menu":
        app.menuOpen = !app.menuOpen;

        if (app.menuOpen) app.store.reset(AT, idOf(app.selected));
        break;
      case "feed-status":
        app.statuses[a.rec] = a.status;
        break;
      case "reset":
        app.store.reset(AT, idOf(a.rec));
        break;
    }

    return null;
  },
  observe: (app) => ({
    selected: app.selected,
    menuOpen: app.menuOpen,
    records: { "V-1": snapOf(app, "V-1"), "V-7": snapOf(app, "V-7") },
    inFlight: app.calls.map((c) => ({ id: c.id, rec: c.rec, action: c.action })),
  }),
  async close(app) {
    for (const call of app.calls.splice(0)) {
      call.resolve({ ok: false, error: { code: "Closed", message: "closed" } });
      await call.done;
    }
  },
});

export default test<Act, Record<never, never>, { changes: typeof changesHost }>({
  id: "vulnerabilities-record-changes",
  maxSteps: 16,
  concurrency: 2,
  hosts: { changes: changesHost },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.changes;

    const out: Choice<Act>[] = [
      choice<Act>({ op: "toggle-menu" }, 2),
      ...RECORDS.flatMap((rec) => [
        choice<Act>({ op: "dismiss-menu", rec }, 3),
        choice<Act>({ op: "accept-proposal", rec }, 3),
        choice<Act>({ op: "reopen", rec }, 2),
        choice<Act>({ op: "select", rec }, 2),
        choice<Act>({ op: "reset", rec }, 1),
        choice<Act>({ op: "feed-status", rec, status: "open" }, 1),
        choice<Act>({ op: "feed-status", rec, status: "dismissed" }, 1),
        choice<Act>({ op: "feed-status", rec, status: "fixed" }, 1),
      ]),
    ];

    for (let index = 0; index < snap.inFlight.length; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 3));
      out.push(choice<Act>({ op: "answer", index, ok: false }, 4));
    }

    return out;
  },
  act(w, a) {
    w.hosts.changes.send(a);
  },
  check(w) {
    const snap = w.snapshots.changes;

    for (const rec of RECORDS) {
      const r = snap.records[rec];
      const running = snap.inFlight.filter((c) => c.rec === rec).length;

      // At most one command in flight per record, even when menu + proposal race in one round.
      expect(running <= 1, `one-in-flight-per-record:${rec}`).toEqual(true);
      expect(r.pending, `pending-matches-in-flight:${rec}`).toEqual(running === 1);

      // A refusal only names its own record, never another record.
      if (r.alertMessage !== null)
        expect(r.alertMessage.includes(rec), `refusal-scoped-to-record:${rec}`).toEqual(true);

      // Obsolete refusals never render once the record's status moved on.
      if (r.status === "fixed") expect(r.alertTag, `no-alert-on-fixed:${rec}`).toEqual("None");

      if (r.errorAction === "dismiss" && r.status !== "open")
        expect(r.alertTag, `no-dismiss-alert-after-status-change:${rec}`).toEqual("None");

      if (r.errorAction === "reopen" && r.status !== "dismissed")
        expect(r.alertTag, `no-reopen-alert-after-status-change:${rec}`).toEqual("None");
    }
  },
});
