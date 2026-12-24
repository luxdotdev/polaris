/**
 * The New schedule page on fixtures (`#preview/schedule`, `#preview/schedule-empty`), for
 * `scripts/sessionScreens.ts`: a synthetic Host and Workspace with its Schedules in the Host
 * model (one paused, one refused, one an agent's into its own session), a session one started, and
 * `schedules.readTime` reading "moon" as unreadable; `#preview/schedule-offline` has the Host offline.
 * Settings → Sessions and the Host's page read its Schedule settings from here too.
 */
import {
  AgentSession,
  Capability,
  HostId,
  ScheduleFiringOutcome,
  ScheduleRule,
  ScheduleTarget,
  ScheduleTimeReading,
  Sequence,
  SessionId,
  Starter,
  Workspace,
  WorkspaceId,
} from "@polaris/protocol";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand/vanilla";
import { App } from "../../../app/App.tsx";
import type {
  ConnectionStatusView,
  MachineView,
  PolarisApi,
  RequestInput,
  RequestMethod,
  RequestOutput,
  Result,
  SubscriptionKind,
} from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { modelFromSnapshot } from "../../../store/hostModel.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { settingsStore } from "../../settings/store.ts";
import { standInBridge } from "../../bridge.ts";
import { fixtureSchedule } from "./fixtures.ts";
import { cronNext, localZone, readingLine } from "../model/when.ts";

export const SCHEDULE_SCENES = [
  "schedule",
  "schedule-empty",
  "schedule-offline",
  "schedule-daybreak",
  "schedule-daybreak-older",
] as const;

export type ScheduleScene = (typeof SCHEDULE_SCENES)[number];

export const scheduleSceneOf = (hash: string): ScheduleScene | null =>
  SCHEDULE_SCENES.find((name) => hash === `#preview/${name}`) ?? null;

const HOST = "studio";

const WORKSPACE = WorkspaceId.make("webapp");

const HOME = "/Users/dev";

const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

const STATUS: ConnectionStatusView = {
  state: "connected",
  failure: null,
  attempt: 0,
  since: 0,
  nextAttemptAt: null,
  host: {
    hostId: HostId.make("h-studio"),
    hostname: "studio",
    platform: "darwin-arm64",
    daemonVersion: "0.0.0",
    homeDir: HOME,
    startedAt: "2026-12-01T00:00:00.000Z",
  },
  capabilities: Capability.literals,
  epoch: 1,
  latencyMs: null,
  lastSeenAt: null,
};

/** Settings → Hosts lists this Mac, so its page shows the Schedules card. */
const MACHINE: MachineView = {
  daemon: null,
  key: HOST,
  kind: "local",
  label: "Vega Studio",
  colour: null,
  alias: null,
  target: null,
  enabled: true,
  forwardAgent: false,
  remoteCommand: null,
  status: STATUS,
  install: null,
};

const workspace = new Workspace({
  id: WORKSPACE,
  path: `${HOME}/code/webapp`,
  name: "webapp",
  isGitRepo: true,
  worktreeRoot: `${HOME}/code/webapp.worktrees`,
  hidden: false,
  registeredAt: "2026-11-01T09:00:00.000Z",
});

/** A cron rule with the next firing it names, so a fixture's rule and "next …" always agree. */
const cron = (expression: string, zone: string) => ({
  rule: ScheduleRule.cases.Cron.make({ expression }),
  zone,
  nextFiringAt: cronNext(expression, zone, new Date())?.toISOString() ?? null,
});

const schedules = () => {
  const zone = localZone();

  return [
    fixtureSchedule(1, {
      message: "Summarize what merged this week and draft the release notes",
      ...cron("0 12 * * 0", zone),
    }),
    fixtureSchedule(2, {
      message: "Triage new issues and label the ones that need a reproduction",
      ...cron("0 9 * * 1-5", zone),
    }),
    fixtureSchedule(3, {
      message: "Rotate the staging certificates and open a pull request",
      rule: ScheduleRule.cases.Cron.make({ expression: "0 6 1 * *" }),
      zone,
      state: "paused",
      pauseReason: "failures",
      consecutiveFailures: 3,
      nextFiringAt: null,
    }),
    // The longest lane there is, beside a long message: the lane keeps to 220px and truncates.
    fixtureSchedule(4, {
      message:
        "Back up the analytics warehouse to cold storage and post the manifest to the channel",
      ...cron("30 2 * * *", zone),
      lastFiring: {
        scheduledFor: at(-20),
        at: at(-20),
        manual: false,
        missed: 0,
        outcome: ScheduleFiringOutcome.cases.Failed.make({ reason: "revoked", detail: "" }),
      },
    }),
    fixtureSchedule(5, {
      message: "Check the deploy finished and report back",
      rule: ScheduleRule.cases.Once.make({ at: at(30) }),
      zone,
      nextFiringAt: at(30),
      target: ScheduleTarget.cases.OwnSession.make({ sessionId: SessionId.make("s-header") }),
    }),
  ];
};

const session = (id: string, title: string, starter: AgentSession["starter"]) =>
  new AgentSession({
    id: SessionId.make(id),
    workspaceId: WORKSPACE,
    harness: "claude",
    title,
    cwd: workspace.path,
    worktreeId: null,
    state: "idle",
    permissionMode: "auto",
    model: "opus",
    effort: "high",
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 3,
    contextUsage: null,
    lastError: null,
    createdAt: at(-30),
    updatedAt: at(-29),
    starter,
  });

const statusOf = (scene: ScheduleScene): ConnectionStatusView => {
  if (scene === "schedule-offline")
    return { ...STATUS, state: "offline", since: Date.now() - 12 * 60_000 };

  return scene === "schedule-daybreak-older"
    ? {
        ...STATUS,
        capabilities: STATUS.capabilities.filter((c) => c !== "session.daybreak-choices"),
      }
    : STATUS;
};

const state = (scene: ScheduleScene): AppState => {
  const rows = scene === "schedule-empty" ? [] : schedules();

  const sessions = [
    session(
      "s-notes",
      "Release notes for the week",
      Starter.cases.Schedule.make({ scheduleId: rows[0]?.id ?? fixtureSchedule(1).id })
    ),
    session("s-header", "Tidy the settings header", Starter.cases.User.make({})),
  ];

  return {
    ...initialState,
    hosts: [
      {
        key: HOST,
        label: "Vega Studio",
        colour: null,
        alias: null,
        kind: "local",
        proofHarness: false,
        status: statusOf(scene),
      },
    ],
    hostModels: {
      [HOST]: {
        ...modelFromSnapshot({
          sequence: Sequence.make(10),
          workspaces: [workspace],
          worktrees: [],
          schedules: rows,
          sessions: (scene === "schedule-empty" ? sessions.slice(1) : sessions).map((s) => ({
            session: s,
            pendingApprovals: [],
            lastTurnPreview: null,
            subagents: [],
          })),
        }),
        synchronized: true,
      },
    },
  };
};

const READY: RequestOutput<"harness.availability"> = {
  harnesses: [
    {
      harness: "claude",
      status: "ready",
      version: "3.0.0",
      minVersion: "2.0.0",
      signInKind: null,
      olderThanTested: null,
      detail: null,
      signInArgv: ["claude", "login"],
      permissionModes: ["supervised", "auto-edits", "auto"],
    },
  ],
  checkedAt: "2026-12-10T00:00:00.000Z",
};

/** "moon" reads as unreadable; anything else as Sundays at 12:00, next and reading computed. */
const readTime = (words: string, zone: string) => {
  const now = new Date();
  const rule = ScheduleRule.cases.Cron.make({ expression: "0 12 * * 0" });
  const next = cronNext(rule.expression, zone, now) ?? now;

  return words.includes("moon")
    ? ScheduleTimeReading.cases.Unreadable.make({})
    : ScheduleTimeReading.cases.Read.make({
        rule,
        zone,
        reading: readingLine(rule, zone, next, now),
        nextFiringAt: next.toISOString(),
      });
};

/** Codex alone; `-older` is a Daemon that can't schedule Daybreak. */
const isDaybreak = (scene: ScheduleScene) =>
  scene === "schedule-daybreak" || scene === "schedule-daybreak-older";

/** `schedule-daybreak`: Codex alone, its Models as `model/list` reported them (ADR 0147). */
export const CODEX_READY: RequestOutput<"harness.availability"> = {
  harnesses: [
    {
      harness: "codex",
      status: "ready",
      version: "0.177.1",
      minVersion: "0.100.0",
      signInKind: null,
      olderThanTested: null,
      detail: null,
      signInArgv: ["codex", "login"],
      permissionModes: ["supervised", "auto-edits", "auto"],
    },
  ],
  checkedAt: "2026-12-15T00:00:00.000Z",
};

const codexModel = (id: string, name: string, daybreak: "available" | "unavailable") => ({
  id,
  name,
  description: null,
  efforts: ["low", "medium", "high"],
  defaultEffort: "medium",
  isDefault: id === "gpt-6-sol",
  security: false,
  gate: null,
  daybreak,
});

export const CODEX_MODELS: RequestOutput<"harness.models"> = {
  harness: "codex",
  models: [
    codexModel("gpt-6-sol", "GPT-6-Sol", "available"),
    codexModel("gpt-6.3-astra", "GPT-6.3-Astra", "unavailable"),
    codexModel("gpt-6-luna", "GPT-6-Luna", "available"),
  ],
  switchesModel: true,
  backgroundsCommands: false,
  stopsSubagents: false,
  runsShellCommands: false,
  steersAttachments: false,
  access: { daybreak: "granted", cvp: "unknown" },
  fetchedAt: "2026-12-15T00:00:00.000Z",
};

const SOL_DAYBREAK = {
  harness: "codex",
  model: "gpt-6-sol",
  effort: "high",
  daybreak: true,
} as const;

/** Settings → Reviewer in the Daybreak scenes. */
export const REVIEWER: RequestOutput<"review.reviewerSettings"> = {
  settings: {
    default: SOL_DAYBREAK,
    workspaces: {},
    onPullRequests: true,
    onSessions: true,
    askAboveLines: 2000,
  },
  resolved: { choice: SOL_DAYBREAK, source: "settings", note: null },
};

type Answer = Result<
  | RequestOutput<"harness.models">
  | RequestOutput<"harness.availability">
  | RequestOutput<"schedules.readTime">
  | RequestOutput<"schedules.hostSettings">
  | RequestOutput<"review.reviewerSettings">
>;

const answer = (
  scene: ScheduleScene,
  method: RequestMethod,
  input: RequestInput<RequestMethod>
): Answer => {
  const daybreak = isDaybreak(scene);

  if (method === "harness.availability") return { ok: true, value: daybreak ? CODEX_READY : READY };

  if (method === "harness.models" && daybreak) return { ok: true, value: CODEX_MODELS };

  if (method === "schedules.readTime" && "words" in input && "zone" in input)
    return { ok: true, value: readTime(input.words, input.zone) };

  if (method === "schedules.hostSettings")
    return { ok: true, value: { agentLimit: 10, timeReader: null } };

  if (method === "review.reviewerSettings" && daybreak) return { ok: true, value: REVIEWER };

  return { ok: false, error: { code: "Unsupported", message: "preview" } };
};

const feed = (scene: ScheduleScene, kind: SubscriptionKind): ReadonlyArray<unknown> => {
  if (kind === "machines") return [[MACHINE]];

  if (kind !== "harness.availability") return [];

  return [isDaybreak(scene) ? CODEX_READY : READY];
};

const bridge = (scene: ScheduleScene): PolarisApi => ({
  // SAFETY: the fixture answers match RequestOutputs for the methods these scenes call.
  request: (method, input) => Promise.resolve(answer(scene, method, input)) as never,
  subscribe: (kind, _input, listener) => {
    // SAFETY: each fixture feed's items match SubscriptionItems for its kind.
    const items = feed(scene, kind) as never;

    if (feed(scene, kind).length > 0) queueMicrotask(() => listener.items(items));

    return () => undefined;
  },
  onAppEvent: () => () => undefined,
});

/** Mounts the shell on the New schedule page; returns the density setter, as `mountPreview`. */
export const mountSchedulePreview = (root: HTMLElement, scene: ScheduleScene) => {
  const store = createStore<AppState>(() => state(scene));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: (density) => store.setState({ density }),
    setAppearance: ({ density, theme }) => store.setState({ density, theme }),
  };

  const navigation = createNavigation({ app: store, storage: null });

  standInBridge(bridge(scene));

  // A saved retired Daybreak default; the app's own settings don't know this fixture Host.
  if (isDaybreak(scene))
    settingsStore.setState((s) => ({
      sessions: {
        ...s.sessions,
        suggestedReplies: {
          enabled: true,
          fallback: { harness: "codex", model: "gpt-6-luna", effort: null, daybreak: true },
        },
      },
      sessionDefaults: {
        ...s.sessionDefaults,
        [HOST]: {
          codex: { model: "gpt-daybreak-blue-latest", effort: null, permissionMode: "auto" },
        },
      },
    }));
  navigation.actions.openSchedules(HOST, WORKSPACE);

  const commands = createCommandRegistry({ platform: "mac" });

  createRoot(root).render(<App value={{ connection, navigation, commands }} />);

  return connection.setDensity;
};
