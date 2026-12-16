/**
 * Tear model for record dismiss/reopen interleavings (15-8, ENG-1524, ADR 0143): concurrent
 * proposal accept vs dismiss menu submit, double clicks on Reopen, selection changes mid-flight,
 * out-of-order Daemon replies, feed status updates arriving while a command is pending, Hosts
 * going away, and the same record id in another Host or Workspace.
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
  type ControlView,
  createRecordChangesStore,
  detailActionViewOf,
  type RecordChangesStore,
} from "./changes.ts";
import type { VulnerabilitiesAt } from "./feed.ts";

type Rec = "V-1" | "V-7";

type HostKey = "local" | "remote";

type Place = "a" | "h" | "w";

type Slot = `${Place}/${Rec}`;

interface SlotInfo {
  readonly slot: Slot;
  readonly at: VulnerabilitiesAt & { readonly hostKey: HostKey };
  readonly rec: Rec;
}

const PARCELBOX = WorkspaceId.make("w-parcelbox");

/** Two places share a Host and two share a Workspace id, so a key missing either collides. */
const PLACES: ReadonlyArray<readonly [Place, SlotInfo["at"]]> = [
  ["a", { hostKey: "local", workspaceId: PARCELBOX }],
  ["h", { hostKey: "remote", workspaceId: PARCELBOX }],
  ["w", { hostKey: "local", workspaceId: WorkspaceId.make("w-ledger") }],
];

const SLOTS: ReadonlyArray<SlotInfo> = PLACES.flatMap(([place, at]) =>
  (["V-1", "V-7"] as const).map((rec) => ({ slot: `${place}/${rec}` as const, at, rec }))
);

const SLOT_BY_NAME = new Map(SLOTS.map((s) => [s.slot, s]));

const infoOf = (slot: Slot): SlotInfo => {
  const info = SLOT_BY_NAME.get(slot);

  if (info === undefined) throw new Error(`unknown slot ${slot}`);

  return info;
};

// SAFETY: SLOTS lists every Slot exactly once, so every key is present.
const bySlot = <T>(f: (slot: Slot) => T) =>
  Object.fromEntries(SLOTS.map((s) => [s.slot, f(s.slot)])) as Record<Slot, T>;

interface Call {
  readonly id: number;
  readonly slot: Slot;
  readonly action: ChangeAction;
  readonly awayAtStart: boolean;
  readonly resolve: (result: Result<Vulnerability>) => void;
  readonly done: Promise<unknown>;
}

interface App {
  readonly store: RecordChangesStore;
  readonly calls: Call[];
  selected: Slot;
  menuOpen: boolean;
  readonly statuses: Record<Slot, VulnerabilityStatus>;
  readonly away: Record<HostKey, boolean>;
  nextCall: number;
}

type Act =
  | { readonly op: "dismiss-menu"; readonly slot: Slot }
  | { readonly op: "accept-proposal"; readonly slot: Slot }
  | { readonly op: "reopen"; readonly slot: Slot }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean }
  | { readonly op: "select"; readonly slot: Slot }
  | { readonly op: "toggle-menu" }
  | { readonly op: "host"; readonly host: HostKey; readonly away: boolean }
  | { readonly op: "feed-status"; readonly slot: Slot; readonly status: VulnerabilityStatus }
  | { readonly op: "reset"; readonly slot: Slot };

interface RecSnap {
  readonly errorAction: ChangeAction | null;
  readonly status: VulnerabilityStatus;
  readonly hostAway: boolean;
  readonly alertTag: "None" | "InMenu" | "UnderActions";
  readonly alertMessage: string | null;
  readonly pending: boolean;
  readonly controls: ReadonlyArray<ControlView>;
}

interface Snap {
  readonly records: Readonly<Record<Slot, RecSnap>>;
  readonly inFlight: ReadonlyArray<{
    readonly id: number;
    readonly slot: Slot;
    readonly action: ChangeAction;
    readonly awayAtStart: boolean;
  }>;
}

const hostAwayOf = (app: App, slot: Slot) => app.away[infoOf(slot).at.hostKey];

const viewOf = (app: App, slot: Slot) => {
  const { at, rec } = infoOf(slot);
  const s = app.store.get(at, VulnerabilityId.make(rec));
  const failure = Option.getOrNull(s.context.error);
  const status = app.statuses[slot];

  const view = detailActionViewOf({
    state: s.value,
    failure,
    status,
    hasProposal: status === "open",
    menuOpen: app.selected === slot && app.menuOpen,
    hostAway: hostAwayOf(app, slot),
  });

  return { failure, status, view };
};

const snapOf = (app: App, slot: Slot): RecSnap => {
  const { failure, status, view } = viewOf(app, slot);

  const alertMessage = AlertView.$match(view.alert, {
    None: () => null,
    InMenu: ({ message }) => message,
    UnderActions: ({ message }) => message,
  });

  return {
    errorAction: failure?.action ?? null,
    status,
    hostAway: hostAwayOf(app, slot),
    alertTag: view.alert._tag,
    alertMessage,
    pending: view.pending,
    controls: [view.dismiss, view.acceptProposal, view.reopen],
  };
};

const SAMPLE = fixtureVulnerabilities(1_700_000_000_000)[0]!;

const stubVulnerability = (rec: Rec, status: VulnerabilityStatus): Vulnerability =>
  patchVulnerability(SAMPLE, { id: VulnerabilityId.make(rec), status });

interface Pending {
  call: number | null;
  resolve: Call["resolve"];
}

const pendingCall = (app: App, out: Pending) => () => {
  out.call = ++app.nextCall;

  return new Promise<Result<Vulnerability>>((r) => {
    out.resolve = r;
  });
};

/** Starts a command only when the decider offers it as ready, as the detail pane's buttons do. */
const startCall = (app: App, slot: Slot, action: ChangeAction, control: ControlView) => {
  if (control !== "ready") return;
  const out: Pending = { call: null, resolve: () => undefined };
  const { at, rec } = infoOf(slot);
  const id = VulnerabilityId.make(rec);
  const awayAtStart = hostAwayOf(app, slot);

  const task =
    action === "dismiss"
      ? app.store.dismiss({ dismiss: pendingCall(app, out) }, at, id, "false-positive", null, null)
      : app.store.reopen({ reopen: pendingCall(app, out) }, at, id, null);

  if (out.call !== null)
    app.calls.push({ id: out.call, slot, action, awayAtStart, resolve: out.resolve, done: task });
};

const answerCall = async (app: App, index: number, ok: boolean) => {
  const [call] = app.calls.splice(index, 1);

  if (call === undefined) return;
  const nextStatus: VulnerabilityStatus = call.action === "dismiss" ? "dismissed" : "open";

  call.resolve(
    ok
      ? { ok: true, value: stubVulnerability(infoOf(call.slot).rec, nextStatus) }
      : {
          ok: false,
          error: { code: "Conflict", message: `Refused ${call.action} on ${call.slot}` },
        }
  );
  await call.done;

  if (ok) app.statuses[call.slot] = nextStatus;
};

const resetSlot = (app: App, slot: Slot) => {
  const { at, rec } = infoOf(slot);

  app.store.reset(at, VulnerabilityId.make(rec));
};

const changesHost = host<App, Act, null, Snap>({
  open: () => ({
    store: createRecordChangesStore(),
    calls: [],
    selected: "a/V-1",
    menuOpen: false,
    statuses: bySlot((): VulnerabilityStatus => "open"),
    away: { local: false, remote: false },
    nextCall: 0,
  }),
  async act(app, a) {
    switch (a.op) {
      case "dismiss-menu":
        startCall(app, a.slot, "dismiss", viewOf(app, a.slot).view.dismiss);
        break;
      case "accept-proposal":
        startCall(app, a.slot, "dismiss", viewOf(app, a.slot).view.acceptProposal);
        break;
      case "reopen":
        startCall(app, a.slot, "reopen", viewOf(app, a.slot).view.reopen);
        break;
      case "answer":
        await answerCall(app, a.index, a.ok);
        break;
      case "select":
        app.selected = a.slot;
        app.menuOpen = false;
        break;
      case "toggle-menu":
        app.menuOpen = !app.menuOpen;

        if (app.menuOpen) resetSlot(app, app.selected);
        break;
      case "host":
        app.away[a.host] = a.away;
        break;
      case "feed-status":
        app.statuses[a.slot] = a.status;
        break;
      case "reset":
        resetSlot(app, a.slot);
        break;
    }

    return null;
  },
  observe: (app) => ({
    records: bySlot((slot) => snapOf(app, slot)),
    inFlight: app.calls.map((c) => ({
      id: c.id,
      slot: c.slot,
      action: c.action,
      awayAtStart: c.awayAtStart,
    })),
  }),
  async close(app) {
    for (const call of app.calls.splice(0)) {
      call.resolve({ ok: false, error: { code: "Closed", message: "closed" } });
      await call.done;
    }
  },
});

const checkRecord = (slot: Slot, r: RecSnap, running: number) => {
  // At most one command in flight per record, even when menu + proposal race in one round.
  expect(running <= 1, `one-in-flight-per-record:${slot}`).toEqual(true);
  // Pending is keyed by Host, Workspace and record: another place's command never shows here.
  expect(r.pending, `pending-matches-in-flight:${slot}`).toEqual(running === 1);

  if (r.hostAway)
    expect(r.controls.includes("ready"), `nothing-ready-while-away:${slot}`).toEqual(false);

  // A refusal only names its own record and place.
  if (r.alertMessage !== null)
    expect(r.alertMessage.endsWith(` ${slot}`), `refusal-scoped-to-record:${slot}`).toEqual(true);

  // Obsolete refusals never render once the record's status moved on.
  if (r.status === "fixed") expect(r.alertTag, `no-alert-on-fixed:${slot}`).toEqual("None");

  if (r.errorAction === "dismiss" && r.status !== "open")
    expect(r.alertTag, `no-dismiss-alert-after-status-change:${slot}`).toEqual("None");

  if (r.errorAction === "reopen" && r.status !== "dismissed")
    expect(r.alertTag, `no-reopen-alert-after-status-change:${slot}`).toEqual("None");
};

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
      ...(["local", "remote"] as const).flatMap((h) => [
        choice<Act>({ op: "host", host: h, away: true }, 1),
        choice<Act>({ op: "host", host: h, away: false }, 2),
      ]),
      ...SLOTS.flatMap(({ slot }) => [
        choice<Act>({ op: "dismiss-menu", slot }, 3),
        choice<Act>({ op: "accept-proposal", slot }, 3),
        choice<Act>({ op: "reopen", slot }, 2),
        choice<Act>({ op: "select", slot }, 2),
        choice<Act>({ op: "reset", slot }, 1),
        choice<Act>({ op: "feed-status", slot, status: "open" }, 1),
        choice<Act>({ op: "feed-status", slot, status: "dismissed" }, 1),
        choice<Act>({ op: "feed-status", slot, status: "fixed" }, 1),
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

    // No command ever starts while its Host is away.
    for (const c of snap.inFlight)
      expect(c.awayAtStart, `no-command-while-away:${c.slot}`).toEqual(false);

    for (const { slot } of SLOTS)
      checkRecord(slot, snap.records[slot], snap.inFlight.filter((c) => c.slot === slot).length);
  },
});
