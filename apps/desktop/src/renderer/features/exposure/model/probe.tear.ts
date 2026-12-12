/**
 * Tear model for probing a Service (06-8, ADR 0143): ⌘↵ twice in one round, replies out of order,
 * the environment switched and the Host dropped or back on a new epoch between a probe and its
 * reply, a stale click past the panel's gate, and a call that throws before it returns. The model,
 * not the store, says which call each view may speak for.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { type ExposureService, SessionId, WorkspaceId } from "@polaris/protocol";
import { Option } from "effect";
import {
  type ProbeScene,
  probeViewOf,
  ProbeView,
  resetProbes,
  runProbe,
  targetOf,
  probeSnapshot,
} from "./probe.ts";

type Env = "none" | "staging";

const AT = {
  hostKey: "local",
  workspaceId: WorkspaceId.make("w-ledger"),
  sessionId: SessionId.make("s-1"),
};

const SERVICE: ExposureService = {
  id: "apps/api",
  name: "api",
  kind: "api",
  frameworks: [],
  dockerfile: null,
  origin: "http://localhost:4000",
  originSource: "inferred",
  originVariable: "base",
  routes: [],
  incomplete: [],
  probedAt: null,
};

interface Call {
  readonly key: string;
  readonly resolve: (
    r: { readonly ok: true } | { readonly ok: false; readonly message: string }
  ) => void;
  readonly done: Promise<void>;
}

interface App {
  env: Env;
  epoch: number;
  away: boolean;
  readonly calls: Call[];
  /** What the model says each target's last settled call answered. */
  readonly refused: Map<string, boolean>;
}

type Act =
  | { readonly op: "probe"; readonly stale: boolean; readonly throwNow: boolean }
  | { readonly op: "switch"; readonly env: Env }
  | { readonly op: "away" }
  | { readonly op: "back" }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean };

interface Snap {
  readonly view: ProbeView["_tag"];
  readonly refusal: boolean;
  readonly away: boolean;
  readonly key: string;
  readonly out: ReadonlyArray<string>;
  readonly refusedHere: boolean;
}

const sceneOf = (app: App): ProbeScene => ({
  at: AT,
  environment: app.env === "none" ? null : app.env,
  epoch: app.epoch,
  away: app.away,
  current: true,
});

/** The model's own name for where a probe goes: the environment and the connection epoch. */
const hereOf = (app: App) => `${app.env}@${app.epoch}`;

const viewOf = (app: App) => {
  const scene = sceneOf(app);
  const snapshot = probeSnapshot(targetOf(scene, SERVICE.id));

  return probeViewOf({
    probe: snapshot.value,
    context: snapshot.context,
    away: scene.away,
    current: scene.current,
    hasOrigin: true,
    hasRoutes: true,
  });
};

/** `stale`: a click from a render before the last change, so the panel's gate is skipped. */
const probe = async (app: App, stale: boolean, throwNow: boolean) => {
  // The panel offers the probe only when its view is Ready, as ⌘↵ and the button do.
  if (!stale && !ProbeView.$is("Ready")(viewOf(app))) return;
  const target = targetOf(sceneOf(app), SERVICE.id);
  const key = hereOf(app);
  let resolve: Call["resolve"] = () => undefined;
  let ran = false;

  const done = runProbe(target, SERVICE, () => {
    ran = true;

    if (throwNow) throw new Error("bridge gone");

    return new Promise((r) => (resolve = r));
  });

  if (!ran) return;

  if (throwNow) {
    await done;
    app.refused.set(key, true);
  } else app.calls.push({ key, resolve: (r) => resolve(r), done });
};

const answer = async (app: App, index: number, ok: boolean) => {
  const [call] = app.calls.splice(index, 1);

  if (call === undefined) return;
  call.resolve(ok ? { ok: true } : { ok: false, message: "refused" });
  await call.done;
  app.refused.set(call.key, !ok);
};

const probeHost = host<App, Act, null, Snap>({
  open: () => {
    resetProbes();

    return { env: "none", epoch: 0, away: false, calls: [], refused: new Map() };
  },
  async act(app, a) {
    switch (a.op) {
      case "probe":
        await probe(app, a.stale, a.throwNow);
        break;
      case "switch":
        app.env = a.env;
        break;
      case "away":
        app.away = true;
        break;
      case "back":
        if (app.away) app.epoch++;
        app.away = false;
        break;
      case "answer":
        await answer(app, a.index, a.ok);
        break;
    }

    return null;
  },
  observe: (app) => {
    const view = viewOf(app);
    const key = hereOf(app);

    return {
      view: view._tag,
      refusal: ProbeView.$is("Ready")(view) && Option.isSome(view.refusal),
      away: app.away,
      key,
      out: app.calls.map((c) => c.key),
      refusedHere: app.refused.get(key) === true,
    };
  },
  async close(app) {
    for (const call of app.calls.splice(0)) {
      call.resolve({ ok: true });
      await call.done;
    }

    resetProbes();
  },
});

export default test<Act, Record<never, never>, { probe: typeof probeHost }>({
  id: "exposure-probe",
  maxSteps: 14,
  concurrency: 2,
  hosts: { probe: probeHost },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "probe", stale: false, throwNow: false }, 4),
      choice<Act>({ op: "probe", stale: true, throwNow: false }, 1),
      choice<Act>({ op: "probe", stale: false, throwNow: true }, 1),
      choice<Act>({ op: "switch", env: "none" }, 1),
      choice<Act>({ op: "switch", env: "staging" }, 1),
      choice<Act>({ op: "away" }, 1),
      choice<Act>({ op: "back" }, 2),
    ];

    for (let index = 0; index < w.snapshots.probe.out.length; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 3));
      out.push(choice<Act>({ op: "answer", index, ok: false }, 3));
    }

    return out;
  },
  act(w, a) {
    w.hosts.probe.send(a);
  },
  check(w) {
    const s = w.snapshots.probe;
    const outHere = s.out.filter((k) => k === s.key).length;

    // One probe per Service, environment and connection, even with ⌘↵ twice in one round.
    for (const key of new Set(s.out))
      expect(s.out.filter((k) => k === key).length, `one-probe-per-target`).toEqual(1);

    // Probing speaks only for a call sent here, and never under the Host away.
    expect(s.view === "Probing", "probing-only-for-a-call-here").toEqual(outHere === 1 && !s.away);
    // A refusal speaks only for this target's own last call, and never while one is out.
    expect(s.refusal, "refusal-only-from-here").toEqual(s.refusedHere && outHere === 0 && !s.away);
  },
});
