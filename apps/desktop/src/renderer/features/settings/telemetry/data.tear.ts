/**
 * Interleaving model (ADR 0143) for each Host's telemetry row (13-2): the Host drops and
 * reconnects, the page reloads the row, and each status read answers late, ok or failed, in any order.
 */
import { PRODUCT_TELEMETRY_CAPABILITY } from "@polaris/protocol";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { HostView, PolarisApi, Result } from "../../../../shared/api.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { askHosts, loadHostTelemetry, resetTelemetry, telemetryRow } from "./data.ts";

interface Pending {
  readonly seq: number;
  readonly answer: (ok: boolean) => void;
}

/** A status read the fake Daemon was sent, and how it answered once it has. */
interface Newest {
  readonly seq: number;
  outcome: "ok" | "failed" | null;
}

interface Main {
  connected: boolean;
  epoch: number;
  sent: number;
  /** The newest read sent since the Host last connected, and how it answered. */
  newest: Newest | null;
  readonly pending: Array<Pending>;
}

type Act =
  | { readonly op: "drop" }
  | { readonly op: "connect" }
  | { readonly op: "reload" }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean };

interface Snap {
  readonly connected: boolean;
  readonly kind: string;
  readonly seq: number | null;
  readonly expected: string | null;
  readonly inFlight: number;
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

    const newest: Newest = { seq, outcome: null };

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

const open = (): Main => {
  const main: Main = { connected: true, epoch: 1, sent: 0, newest: null, pending: [] };

  const api: PolarisApi = {
    request: (method) => {
      if (method === "telemetry.status")
        // SAFETY: telemetry.status answers a TelemetryStatus, which statusRead builds.
        return statusRead(main) as never;
      const value = method === "telemetry.installationIds" ? { ids: [] } : null;

      // SAFETY: the row reads only these three methods; the other two answer at once.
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

  if (newest === null || newest.outcome === null) return null;

  return newest.outcome === "ok" ? `ready ${newest.seq}` : `failed read ${newest.seq}`;
};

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
  }),
  async close(main) {
    for (const read of main.pending.splice(0)) read.answer(true);
    await drain();
    standInBridge(null);
    resetTelemetry();
  },
});

export default test<Act, null, { telemetry: typeof telemetryHost }>({
  id: "telemetry-host-row",
  maxSteps: 14,
  concurrency: 2,
  hosts: { telemetry: telemetryHost },
  state: () => null,
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.telemetry;

    const out: Choice<Act>[] = [
      choice<Act>(snap.connected ? { op: "drop" } : { op: "connect" }, 2),
    ];

    if (snap.connected) out.push(choice<Act>({ op: "reload" }, 2));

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
  },
});
