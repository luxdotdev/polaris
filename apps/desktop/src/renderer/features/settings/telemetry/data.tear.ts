/**
 * Interleaving model (ADR 0143) for each Host's telemetry row (13-2): the Host drops and
 * reconnects, the page reloads the row or resets its Installation IDs, and each status read and
 * reset answers late, in any order.
 */
import { PRODUCT_TELEMETRY_CAPABILITY, TelemetryInstallationId } from "@polaris/protocol";
import { assert, choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { HostView, PolarisApi, Result } from "../../../../shared/api.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { standInBridge } from "../../bridge.ts";
import {
  askHosts,
  loadHostTelemetry,
  resetInstallationIds,
  resetTelemetry,
  telemetryRow,
} from "./data.ts";

interface Pending {
  readonly seq: number;
  readonly answer: (ok: boolean) => void;
}

/** A status read the fake Daemon was sent, and how it answered once it has. */
interface Newest {
  readonly seq: number;
  outcome: "ok" | "failed" | null;
  /** Sent with the last report and IDs (a load), not alone (a refresh after a reset). */
  full: boolean;
}

interface Main {
  connected: boolean;
  epoch: number;
  sent: number;
  /** The newest read sent since the Host last connected, and how it answered. */
  newest: Newest | null;
  readonly pending: Array<Pending>;
  /** The Host's Installation IDs generation: each reset it receives makes a new one. */
  ids: number;
  /** Resets the Host has applied whose answers haven't reached the app yet. */
  readonly resets: Array<() => void>;
}

type Act =
  | { readonly op: "drop" }
  | { readonly op: "connect" }
  | { readonly op: "reload" }
  | { readonly op: "reset" }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean }
  | { readonly op: "land"; readonly index: number };

interface Snap {
  readonly connected: boolean;
  readonly kind: string;
  readonly seq: number | null;
  readonly expected: string | null;
  readonly inFlight: number;
  readonly resetsOut: number;
  /** The row's Installation IDs generation, when it is ready. */
  readonly shownIds: number | null;
  readonly hostIds: number;
}

const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

const viewOf = (main: Main): HostView => {
  const base = hostView("mac", main.connected ? "connected" : "reconnecting");

  return {
    ...base,
    // SAFETY: the model's Host announces only the real Product telemetry capability.
    status: {
      ...base.status,
      epoch: main.epoch,
      capabilities: [PRODUCT_TELEMETRY_CAPABILITY],
    },
  };
};

const statusRead = (main: Main) =>
  new Promise<Result<unknown>>((resolve) => {
    const seq = ++main.sent;

    const newest: Newest = { seq, outcome: null, full: false };

    main.newest = newest;
    main.pending.push({
      seq,
      answer: (ok) => {
        if (main.newest?.seq === seq) newest.outcome = ok ? "ok" : "failed";
        resolve(
          ok
            ? {
                ok: true,
                value: {
                  state: "sending",
                  reason: null,
                  tiers: { usageMetrics: true, crashReports: true, cpuProfiles: false },
                  lockedOff: false,
                  lastReportHour: null,
                  queuedReports: seq,
                },
              }
            : { ok: false, error: { code: "Timeout", message: `read ${seq}` } }
        );
      },
    });
  });

const idsOf = (generation: number) => ({
  ids: [
    {
      processKind: "daemon" as const,
      installationId: TelemetryInstallationId.make(generation.toString(16).padStart(32, "0")),
      createdAt: "2026-12-01T00:00:00.000Z",
    },
  ],
});

/** The Host applies the reset as it arrives; its answer reaches the app when the model says. */
const resetRead = (main: Main) => {
  main.ids += 1;
  const value = idsOf(main.ids);

  // A reset supersedes the reads before it: none of those names the row any more.
  main.newest = null;

  return new Promise<Result<unknown>>((resolve) =>
    main.resets.push(() => resolve({ ok: true, value }))
  );
};

const open = (): Main => {
  const main: Main = {
    connected: true,
    epoch: 1,
    sent: 0,
    newest: null,
    pending: [],
    ids: 1,
    resets: [],
  };

  const api: PolarisApi = {
    request: (method) => {
      if (method === "telemetry.status")
        // SAFETY: telemetry.status answers a TelemetryStatus, which statusRead builds.
        return statusRead(main) as never;

      if (method === "telemetry.resetInstallationIds")
        // SAFETY: the reset answers the Host's new Installation IDs, which resetRead builds.
        return resetRead(main) as never;

      // The IDs are read in the same tick as the load's status read, so that read is a full load.
      if (method === "telemetry.installationIds" && main.newest !== null) main.newest.full = true;
      const value = method === "telemetry.installationIds" ? idsOf(main.ids) : null;

      // SAFETY: the row reads only these methods; the last report and the IDs answer at once.
      return Promise.resolve({ ok: true, value }) as never;
    },
    subscribe: () => () => {},
    onAppEvent: () => () => {},
  };

  resetTelemetry();
  standInBridge(api);
  askHosts([viewOf(main)]);

  return main;
};

const expectedOf = (main: Main) => {
  if (!main.connected) return "reconnecting";
  const newest = main.newest;

  if (newest === null || newest.outcome === null || !newest.full) return null;

  return newest.outcome === "ok" ? `ready ${newest.seq}` : `failed read ${newest.seq}`;
};

const shownIdsOf = () => {
  const row = telemetryRow("mac");

  if (row?.kind !== "ready") return null;
  const hex = row.ids?.[0]?.installationId;

  return hex === undefined ? null : Number.parseInt(hex, 16);
};

const MAC = { key: "mac", name: "Mac", colour: "", telemetry: { kind: "loading" } } as const;

const shownOf = () => {
  const row = telemetryRow("mac");

  if (row === undefined) return "none";

  if (row.kind === "ready") return `ready ${row.status.queuedReports}`;

  if (row.kind === "failed") return `failed ${row.message}`;

  return row.kind;
};

const telemetryHost = host<Main, Act, null, Snap>({
  open,
  async act(main, a) {
    if (a.op === "drop") {
      main.connected = false;
      askHosts([viewOf(main)]);
    } else if (a.op === "connect") {
      main.connected = true;
      main.epoch += 1;
      main.newest = null;
      askHosts([viewOf(main)]);
    } else if (a.op === "reload") void loadHostTelemetry("mac");
    else if (a.op === "reset") void resetInstallationIds([MAC]);
    else if (a.op === "land") main.resets.splice(a.index, 1)[0]?.();
    else main.pending.splice(a.index, 1)[0]?.answer(a.ok);
    await drain();

    return null;
  },
  observe: (main) => ({
    connected: main.connected,
    kind: shownOf(),
    seq: main.newest?.seq ?? null,
    expected: expectedOf(main),
    inFlight: main.pending.length,
    resetsOut: main.resets.length,
    shownIds: shownIdsOf(),
    hostIds: main.ids,
  }),
  async close(main) {
    for (const land of main.resets.splice(0)) land();

    for (const read of main.pending.splice(0)) read.answer(true);
    await drain();
    standInBridge(null);
    resetTelemetry();
  },
});

export default test<Act, null, { telemetry: typeof telemetryHost }>({
  id: "telemetry-host-row",
  maxSteps: 16,
  concurrency: 2,
  hosts: { telemetry: telemetryHost },
  state: () => null,
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.telemetry;

    const out: Choice<Act>[] = [
      choice<Act>(snap.connected ? { op: "drop" } : { op: "connect" }, 2),
    ];

    if (snap.connected) out.push(choice<Act>({ op: "reload" }, 2));

    // Reset IDs is offered only on a row that is ready.
    if (snap.kind.startsWith("ready")) out.push(choice<Act>({ op: "reset" }, 2));

    for (let index = 0; index < snap.resetsOut; index++)
      out.push(choice<Act>({ op: "land", index }, 3));

    for (let index = 0; index < snap.inFlight; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 3));
      out.push(choice<Act>({ op: "answer", index, ok: false }, 2));
    }

    return out;
  },
  act(w, a) {
    w.hosts.telemetry.send(a);
  },
  check(w) {
    const snap = w.snapshots.telemetry;

    if (!snap.connected) expect(snap.kind, "a-dropped-host-row-says-so").toEqual("reconnecting");

    if (snap.expected !== null)
      expect(snap.kind, "the-newest-read-names-the-row").toEqual(snap.expected);

    const settled = snap.connected && snap.inFlight === 0 && snap.resetsOut === 0;

    if (settled) assert(snap.kind !== "loading", "a-settled-row-never-stays-loading", snap.kind);

    if (settled && snap.shownIds !== null)
      expect(snap.shownIds, "a-settled-row-shows-the-hosts-ids").toEqual(snap.hostIds);
  },
});
