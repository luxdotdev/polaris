/**
 * `#settings/<scene>`: Settings in the real shell on worst-case fixtures (the break-UI pass,
 * ENG-499). Scenes: `usage-heavy` (four Harnesses, eighteen Models, billions of tokens, plan
 * limits past their window), `usage-one` (one token), `usage-empty`, `usage-none` (no Host reports
 * Usage), `usage-hosts` (two Hosts report Usage) and `appearance`. Its own chunk.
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
import { HOSTS as NEEDS_YOU_HOSTS } from "../../needs-you/preview/fixtures.ts";
import { CODEX_ONLY, EMPTY, HEAVY, LIMITS, ONE } from "./fixtures.ts";

const UNSUPPORTED = { ok: false, error: { code: "Unsupported", message: "preview" } } as const;

const USAGE = new Map<string, UsageQueryView | null>([
  ["usage-heavy", HEAVY],
  ["usage-hosts", HEAVY],
  ["usage-one", ONE],
  ["usage-empty", EMPTY],
  ["usage-none", null],
]);

const host = (at = 0): HostView => {
  const base = NEEDS_YOU_HOSTS[at];

  if (base === undefined) throw new Error(`needs-you fixtures have no Host ${at}`);

  return base;
};

/** The second Host in `usage-hosts` answers with Codex alone. */
const answerFor = (usage: UsageQueryView | null, hostKey: string | null) =>
  usage !== null && hostKey === host(1).key ? CODEX_ONLY : usage;

const bridge = (usage: UsageQueryView | null, heavy: boolean): PolarisApi => ({
  request: (method, input) => {
    const hostKey = input !== null && "hostKey" in input ? String(input.hostKey) : null;
    const answer = method === "usage.query" ? answerFor(usage, hostKey) : null;

    // SAFETY: usage.query is the only answered method, with its output type.
    return Promise.resolve((answer === null ? UNSUPPORTED : { ok: true, value: answer }) as never);
  },
  subscribe: (kind, _input, listener) => {
    if (kind === "usage" && heavy && "hostKey" in _input && _input.hostKey === host().key) {
      // SAFETY: only the usage feed is answered, and its items are Usage stream items.
      listener.items(LIMITS as never);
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
  const section: SettingsSection = scene === "appearance" ? "appearance" : "usage";

  standInBridge(bridge(usage, scene === "usage-heavy" || scene === "usage-hosts"));
  navigation.actions.openSettings(section);

  createRoot(root).render(
    <App value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }} />
  );

  return connection.setDensity;
};
