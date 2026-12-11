/**
 * The New schedule page on fixtures (`#preview/schedule`, `#preview/schedule-empty`), for
 * `scripts/sessionScreens.ts`: a synthetic Host and Workspace, its Schedules (one paused), a
 * session one of them started, and `schedules.readTime` answering "moon" as unreadable.
 */
import {
  AgentSession,
  Capability,
  HostId,
  ScheduleRule,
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
import { standInBridge } from "../../bridge.ts";
import { fixtureSchedule } from "./fixtures.ts";
import { localZone } from "../model/when.ts";

export const SCHEDULE_SCENES = ["schedule", "schedule-empty"] as const;

export type ScheduleScene = (typeof SCHEDULE_SCENES)[number];

export const scheduleSceneOf = (hash: string): ScheduleScene | null =>
  SCHEDULE_SCENES.find((name) => hash === `#preview/${name}`) ?? null;

const HOST = "studio";

const WORKSPACE = WorkspaceId.make("webapp");

const HOME = "/Users/dev";

const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

const workspace = new Workspace({
  id: WORKSPACE,
  path: `${HOME}/code/webapp`,
  name: "webapp",
  isGitRepo: true,
  worktreeRoot: `${HOME}/code/webapp.worktrees`,
  hidden: false,
  registeredAt: "2026-11-01T09:00:00.000Z",
});

const schedules = () => {
  const zone = localZone();

  return [
    fixtureSchedule(1, {
      message: "Summarize what merged this week and draft the release notes",
      rule: ScheduleRule.cases.Cron.make({ expression: "0 12 * * 0" }),
      zone,
      nextFiringAt: at(70),
    }),
    fixtureSchedule(2, {
      message: "Triage new issues and label the ones that need a reproduction",
      zone,
      nextFiringAt: at(17),
    }),
    fixtureSchedule(3, {
      message: "Rotate the staging certificates and open a pull request",
      rule: ScheduleRule.cases.Cron.make({ expression: "0 6 1 * *" }),
      zone,
      state: "paused",
      pauseReason: "requested",
      nextFiringAt: null,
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

const state = (scene: ScheduleScene): AppState => {
  const rows = scene === "schedule" ? schedules() : [];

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
        label: "Mac Studio",
        colour: null,
        alias: null,
        kind: "local",
        proofHarness: false,
        status: {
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
        },
      },
    ],
    hostModels: {
      [HOST]: {
        ...modelFromSnapshot({
          sequence: Sequence.make(10),
          workspaces: [workspace],
          worktrees: [],
          sessions: (scene === "schedule" ? sessions : sessions.slice(1)).map((s) => ({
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

/** "moon" reads as unreadable; anything else as Sundays at 12:00. */
const readTime = (words: string, zone: string) =>
  words.includes("moon")
    ? ScheduleTimeReading.cases.Unreadable.make({})
    : ScheduleTimeReading.cases.Read.make({
        rule: ScheduleRule.cases.Cron.make({ expression: "0 12 * * 0" }),
        zone,
        reading: "Sundays at 12:00 · next Dec 13 · New York time",
        nextFiringAt: at(70),
      });

type Answer = Result<RequestOutput<"harness.availability"> | RequestOutput<"schedules.readTime">>;

const answer = (method: RequestMethod, input: RequestInput<RequestMethod>): Answer => {
  if (method === "harness.availability") return { ok: true, value: READY };

  if (method === "schedules.readTime" && "words" in input && "zone" in input)
    return { ok: true, value: readTime(input.words, input.zone) };

  return { ok: false, error: { code: "Unsupported", message: "preview" } };
};

const feed = (scene: ScheduleScene, kind: SubscriptionKind): ReadonlyArray<unknown> => {
  if (kind === "harness.availability") return [READY];

  return kind === "schedules.watch" ? [scene === "schedule" ? schedules() : []] : [];
};

const bridge = (scene: ScheduleScene): PolarisApi => ({
  // SAFETY: the fixture answers match RequestOutputs for the methods these scenes call.
  request: (method, input) => Promise.resolve(answer(method, input)) as never,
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
  navigation.actions.openSchedules(HOST, WORKSPACE);

  const commands = createCommandRegistry({ platform: "mac" });

  createRoot(root).render(<App value={{ connection, navigation, commands }} />);

  return connection.setDensity;
};
