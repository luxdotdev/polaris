/**
 * The Product telemetry setting (19-7) under interleavings: switches flipped while a write is on
 * its way, reads and writes answered in any order or failing, and Try again mid-flight.
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { DEFAULT_PRODUCT_TELEMETRY_SETTINGS } from "@polaris/protocol";
import type { TelemetryAction, Tier } from "./actions.ts";
import type { SettingRead, TelemetryConsent } from "./consent.ts";
import type { SettingAccess } from "./model.ts";
import { createTelemetrySetting } from "./setting.ts";
import { settingViewOf } from "./settingMachine.ts";

/** The tiers the model flips; profiles behave as these do. */
type Flipped = Exclude<Tier, "cpuProfiles">;

const TIERS: ReadonlyArray<Flipped> = ["usageMetrics", "crashReports"];

const flipped = (tier: Tier): tier is Flipped => tier !== "cpuProfiles";

type Tiers = Record<Flipped, boolean>;

/** A call to the Host: a read, or a choice's read and then its write, each answered in turn. */
interface Call {
  readonly kind: "read" | "act";
  readonly action: TelemetryAction | null;
  /** An act's read of the Host's value, which its write is built on. */
  base: Tiers | null;
  readonly answer: (ok: boolean) => void;
  settled: boolean;
}

interface App {
  readonly setting: ReturnType<typeof createTelemetrySetting>;
  readonly calls: Call[];
  /** What the Host holds. */
  stored: Tiers;
  /** Each tier's last choice on the phone. */
  readonly chosen: Partial<Tiers>;
  /** Tiers whose last choice's write failed: the page says so, and the Host keeps its value. */
  readonly lost: Set<Flipped>;
}

type Act =
  | { readonly op: "flip"; readonly tier: Flipped; readonly on: boolean }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean }
  | { readonly op: "retry" };

interface Snap {
  readonly pending: ReadonlyArray<{ readonly index: number; readonly kind: string }>;
  readonly stored: Tiers;
  readonly chosen: Partial<Tiers>;
  readonly lost: ReadonlyArray<Flipped>;
  readonly shown: Tiers | null;
  readonly saving: boolean;
  readonly saveFailed: boolean;
}

const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const accessOf = (tiers: Tiers): SettingAccess => ({
  kind: "ready",
  hosts: [
    {
      hostId: "a",
      setting: { ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS, ...tiers, explicit: true },
      tiers: { ...tiers, cpuProfiles: false },
    },
  ],
});

const consentOf = (app: () => App): TelemetryConsent => ({
  read: () =>
    new Promise<SettingRead>((resolve) => {
      app().calls.push({
        kind: "read",
        action: null,
        base: null,
        settled: false,
        answer: (ok) =>
          resolve({ access: ok ? accessOf(app().stored) : { kind: "failed" }, statuses: {} }),
      });
    }),
  act: (_, action) =>
    new Promise<boolean>((resolve) => {
      app().calls.push({ kind: "act", action, base: null, settled: false, answer: resolve });
    }),
});

/** An act answers twice: its read of the Host's value, then its write of that value changed. */
const answer = (app: App, call: Call, ok: boolean) => {
  const { action } = call;

  if (call.kind === "read" || action === null || !ok) {
    if (action?.kind === "tier" && flipped(action.tier) && app.chosen[action.tier] === action.on)
      app.lost.add(action.tier);
    call.settled = true;
    call.answer(ok);

    return;
  }

  if (call.base === null) {
    call.base = { ...app.stored };

    return;
  }

  if (action.kind === "tier" && flipped(action.tier))
    app.stored = { ...call.base, [action.tier]: action.on };
  call.settled = true;
  call.answer(true);
};

const open = (): App => {
  let opened: App | null = null;

  const app: App = {
    setting: createTelemetrySetting(
      consentOf(() => {
        if (opened === null) throw new Error("the app isn't open");

        return opened;
      })
    ),
    calls: [],
    stored: { usageMetrics: true, crashReports: true },
    chosen: {},
    lost: new Set(),
  };

  opened = app;
  app.setting.follow([], "a:1");

  return app;
};

const run = (app: App, a: Act) => {
  if (a.op === "retry") return app.setting.retry();

  if (a.op === "flip") {
    app.chosen[a.tier] = a.on;
    app.lost.delete(a.tier);

    return app.setting.act({ kind: "tier", tier: a.tier, on: a.on });
  }

  const call = app.calls[a.index];

  if (call !== undefined && !call.settled) answer(app, call, a.ok);
};

const observe = (app: App): Snap => {
  const view = settingViewOf(app.setting.get());
  const host = view.access.kind === "ready" ? view.access.hosts[0] : undefined;

  return {
    pending: app.calls.flatMap((c, index) => (c.settled ? [] : [{ index, kind: c.kind }])),
    stored: app.stored,
    chosen: { ...app.chosen },
    lost: [...app.lost],
    shown:
      host === undefined
        ? null
        : { usageMetrics: host.tiers.usageMetrics, crashReports: host.tiers.crashReports },
    saving: view.saving,
    saveFailed: view.saveFailed,
  };
};

const settingHost = host<App, Act, null, Snap>({
  open,
  act: async (app, a) => {
    run(app, a);
    await settle();

    return null;
  },
  observe,
  close: (app) => app.setting.clear(),
});

export default test<Act, undefined, { setting: typeof settingHost }>({
  id: "mobile-telemetry-setting",
  maxSteps: 16,
  hosts: { setting: settingHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.setting;

    const list: Choice<Act>[] = s.pending.flatMap(({ index }) => [
      choice<Act>({ op: "answer", index, ok: true }, 4),
      choice<Act>({ op: "answer", index, ok: false }, 1),
    ]);

    if (s.shown !== null)
      for (const tier of TIERS) list.push(choice<Act>({ op: "flip", tier, on: !s.shown[tier] }, 2));

    list.push(choice<Act>({ op: "retry" }));

    return list;
  },
  act(w, a) {
    w.hosts.setting.send(a);
  },
  check(w) {
    const s = w.snapshots.setting;
    const acts = s.pending.filter((p) => p.kind === "act").length;

    assert(acts <= 1, "one-write-at-a-time", `${acts} writes in flight`);
    assert(!(s.saveFailed && s.saving), "failure-after-writes", JSON.stringify(s));

    // While a write is on its way, the switches show each choice not lost, whatever a read said.
    if (s.saving && s.shown !== null)
      for (const tier of TIERS) {
        const chosen = s.chosen[tier];

        if (chosen !== undefined && !s.lost.includes(tier))
          assert(s.shown[tier] === chosen, "choice-shown-while-saving", JSON.stringify(s));
      }

    if (s.pending.length > 0 || s.shown === null) return;

    // Quiet: the switches show what the Host has, and each choice stuck unless a save failed.
    assert(
      JSON.stringify(s.shown) === JSON.stringify(s.stored),
      "shows-the-host",
      JSON.stringify(s)
    );

    for (const tier of TIERS) {
      const chosen = s.chosen[tier];

      if (chosen !== undefined && !s.lost.includes(tier))
        assert(s.stored[tier] === chosen, "choices-stick", JSON.stringify(s));
    }
  },
});
