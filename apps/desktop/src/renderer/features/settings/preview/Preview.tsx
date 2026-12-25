/**
 * `#settings/<scene>`: Settings in the real shell on worst-case fixtures (the break-UI pass,
 * ENG-499). Scenes: `usage-heavy` (four Harnesses, eighteen Models, billions of tokens, plan
 * limits past their window), `usage-one` (one token), `usage-empty`, `usage-none` (no Host reports
 * Usage), `usage-hosts` (two Hosts report Usage), `usage-sources` (six providers through
 * CodexBar on one Host, none on the other, two Claude and two Codex accounts, Claude Ultra with
 * no 5-hour window), `usage-checks` (Plan Limits, checks on; a second Host too old for the switch),
 * `usage-checks-off` (checks off on the one Host, nothing to show), `appearance`, and Product telemetry: `telemetry` (sending, DO_NOT_TRACK,
 * offline), `telemetry-new` (held, no report yet), `telemetry-error` (the Daemon's RPCs aren't
 * implemented) and `telemetry-notice` (Paper T2); and `constellations` (two Hosts with different
 * worker defaults, a third offline); and `daybreak-reviewer` and `daybreak-replies` (one of two
 * Hosts can't save the Daybreak pick). Its own chunk.
 */
import { Match } from "effect";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand/vanilla";
import type { HostView, PolarisApi, UsageQueryView } from "../../../../shared/api.ts";
import { App } from "../../../app/App.tsx";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import type { SettingsSection } from "../../../routes/selection.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { standInBridge } from "../../bridge.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import {
  NoticeScene,
  seedTelemetryChoice,
  telemetryAnswer,
  telemetryHosts,
} from "../telemetry/preview.tsx";
import { daybreakAnswer, daybreakHosts, isDaybreakScene, seedDaybreakReplies } from "./daybreak.ts";
import { HOSTS as NEEDS_YOU_HOSTS } from "../../needs-you/preview/fixtures.ts";
import {
  CODEX_ONLY,
  EMPTY,
  HEAVY,
  LIMITS,
  ONE,
  OTHER_WORKER_DEFAULTS,
  SOURCES_WITH_CODEXBAR,
  SOURCES_WITHOUT_CODEXBAR,
  WITH_CODEXBAR,
  WORKER_DEFAULTS,
} from "./fixtures.ts";

const SOURCES = "usage.plan-limit-sources" as const;

const UNSUPPORTED = { ok: false, error: { code: "Unsupported", message: "preview" } } as const;

const USAGE = new Map<string, UsageQueryView | null>([
  ["usage-heavy", HEAVY],
  ["usage-hosts", HEAVY],
  ["usage-sources", WITH_CODEXBAR],
  ["usage-checks", HEAVY],
  ["usage-checks-off", WITH_CODEXBAR],
  ["usage-one", ONE],
  ["usage-empty", EMPTY],
  ["usage-none", null],
]);

const host = (at = 0): HostView => {
  const base = NEEDS_YOU_HOSTS[at];

  if (base === undefined) throw new Error(`needs-you fixtures have no Host ${at}`);

  return base;
};

/** The second Host in `usage-hosts` answers with Codex alone; without CodexBar in `usage-sources`. */
const answerFor = (usage: UsageQueryView | null, hostKey: string | null) =>
  usage !== null && hostKey === host(1).key ? CODEX_ONLY : usage;

type Limits = "heavy" | "sources" | null;

const limitsFor = (limits: Limits, hostKey: string): ReadonlyArray<unknown> =>
  Match.value(limits).pipe(
    Match.when("heavy", () => (hostKey === host().key ? LIMITS : [])),
    Match.when("sources", () =>
      hostKey === host().key ? SOURCES_WITH_CODEXBAR : SOURCES_WITHOUT_CODEXBAR
    ),
    Match.orElse(() => [])
  );

const answer = (usage: UsageQueryView | null, method: string, hostKey: string | null) =>
  Match.value(method).pipe(
    Match.when("usage.query", () => answerFor(usage, hostKey)),
    // The CodexBar setting is unset until the user flips it.
    Match.when("usage.codexbar", () => ({ unset: true })),
    Match.when("usage.setCodexbar", () => ({ unset: true })),
    Match.when("constellation.defaults.get", () => ({
      settings: hostKey === host().key ? WORKER_DEFAULTS : OTHER_WORKER_DEFAULTS,
    })),
    Match.orElse(() => null)
  );

const bridge = (usage: UsageQueryView | null, limits: Limits, scene: string): PolarisApi => ({
  request: (method, input) => {
    const hostKey = input !== null && "hostKey" in input ? String(input.hostKey) : null;
    const telemetry = telemetryAnswer(scene, method, hostKey);

    if (telemetry !== null) {
      // SAFETY: the fake Daemons answer each telemetry method with that method's output.
      return Promise.resolve(telemetry as never);
    }

    if (method === "usage.planLimitTools") {
      // SAFETY: this method's output is a boolean.
      return Promise.resolve({ ok: true, value: scene !== "usage-checks-off" } as never);
    }

    const value = daybreakAnswer(scene, method, hostKey) ?? answer(usage, method, hostKey);
    const unset = value !== null && "unset" in value;

    // SAFETY: each answered method gets its output type; the CodexBar setting answers null.
    return Promise.resolve(
      (value === null ? UNSUPPORTED : { ok: true, value: unset ? null : value }) as never
    );
  },
  subscribe: (kind, input, listener) => {
    const items = kind === "usage" && "hostKey" in input ? limitsFor(limits, input.hostKey) : [];

    if (items.length > 0) {
      // SAFETY: only the usage feed is answered, and its items are Usage stream items.
      listener.items(items as never);
    }

    return () => undefined;
  },
  onAppEvent: () => () => undefined,
});

export const mountSettingsPreview = (root: HTMLElement, hash: string) => {
  const scene = hash.replace(/^#settings\//, "");
  const usage = USAGE.get(scene) ?? null;
  const base = host();

  // No Host reports Usage: the one Host lacks the capability.
  const hosts: ReadonlyArray<HostView> = Match.value(scene).pipe(
    Match.when("usage-none", () => [{ ...base, status: { ...base.status, capabilities: [] } }]),
    Match.when("usage-hosts", () => [base, host(1)]),
    Match.when("usage-checks", () => [
      base,
      { ...host(1), status: { ...host(1).status, capabilities: ["usage" as const] } },
    ]),
    Match.when("constellations", () => [
      base,
      host(1),
      { ...host(2), status: { ...host(2).status, state: "offline" as const } },
    ]),
    Match.when("usage-sources", () => [
      { ...base, status: { ...base.status, capabilities: [...base.status.capabilities, SOURCES] } },
      host(1),
    ]),
    Match.when(
      (s) => s.startsWith("telemetry"),
      (s) => telemetryHosts(base, s)
    ),
    Match.when(isDaybreakScene, () => daybreakHosts(base)),
    Match.orElse(() => [base])
  );

  const store = createStore<AppState>(() => ({ ...initialState, hosts }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: (density) => store.setState({ density }),
    setAppearance: ({ density, theme }) => store.setState({ density, theme }),
  };

  const navigation = createNavigation({ app: store, storage: null });

  const section: SettingsSection = Match.value(scene).pipe(
    Match.when("appearance", () => "appearance" as const),
    Match.when("constellations", () => "constellations" as const),
    Match.when("daybreak-reviewer", () => "reviewer" as const),
    Match.when("daybreak-replies", () => "sessions" as const),
    Match.when(
      (s) => s.startsWith("telemetry"),
      () => "telemetry" as const
    ),
    Match.orElse(() => "usage" as const)
  );

  const limits: Limits = Match.value(scene).pipe(
    Match.whenOr("usage-heavy", "usage-hosts", "usage-checks", () => "heavy" as const),
    Match.when("usage-sources", () => "sources" as const),
    Match.orElse(() => null)
  );

  standInBridge(bridge(usage, limits, scene));
  const value = { connection, navigation, commands: createCommandRegistry({ platform: "mac" }) };

  if (scene.startsWith("telemetry")) seedTelemetryChoice(scene === "telemetry-notice");

  if (isDaybreakScene(scene)) seedDaybreakReplies();

  if (scene === "telemetry-notice") {
    createRoot(root).render(
      <AppProvider value={value}>
        <NoticeScene />
      </AppProvider>
    );

    return connection.setDensity;
  }

  navigation.actions.openSettings(section);
  createRoot(root).render(<App value={value} />);

  return connection.setDensity;
};
