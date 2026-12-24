/**
 * The Constellation tab on fixtures, for screenshots against Paper C1–C9: `#constellation/<scene>`
 * renders the real shell on a stand-in store and a fake Daemon. Its own chunk.
 */
import {
  Capability,
  constellationSummaryOf,
  HostId,
  Sequence,
  TaskId,
  TurnId,
} from "@polaris/protocol";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand/vanilla";
import type { HostView, PolarisApi } from "../../../../shared/api.ts";
import { App } from "../../../app/App.tsx";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { modelFromSnapshot } from "../../../store/hostModel.ts";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { standInBridge } from "../../bridge.ts";
import { showOutput } from "../../session/index.ts";
import { installConstellationClient } from "../client.ts";
import { type ConstellationRecord, startedRecord, type WorkerFacts } from "../model/index.ts";
import { showLeadTab } from "../leadTab.ts";
import { pickTab } from "../../session/output/front/index.ts";
import { type LeadTab, type LeadUi, leadKey, patchLeadUi, setSignals } from "../state.ts";
import { fakeClient } from "./fakeClient.ts";
import { addLongEntries, resetLogbook, subscribeLogbook } from "./logbook.ts";
import {
  askedYou,
  c1Record,
  constellationOf,
  DEVBOX,
  completedAttempts,
  handedUpAttempts,
  LEAD,
  slugRecord,
  STUDIO,
  WORKSPACE,
} from "./graph.ts";
import { FAILURE_SIGNALS, failuresRecord } from "./failures.ts";
import { STARTUP_SIGNALS, withStartupSetups } from "./startup.ts";
import { chromeRecord } from "./chrome.ts";
import {
  loopCappedRecord,
  loopExitedRecord,
  loopLintRecord,
  loopRunningRecord,
  loopSessions,
} from "./loops.ts";
import { largeRecord } from "./large.ts";
import { NAVIGATOR, navigatedLead, navigatorModel, navigatorSession } from "./navigator.ts";
import { fixtureRecord, fixtureSessions } from "../../mission-control/constellation/fixture.ts";
import { worstRecords } from "./worst.ts";
import { b8Model, setupRecord, setupSessions } from "./setup.ts";
import { statsFixture } from "./stats.ts";
import {
  SITE_LEAD,
  SITE_RECEIPTS,
  SITE_SIGNALS,
  SITE_WORKSPACE,
  siteRecord,
  siteState,
} from "./site.ts";
import { formerRecords, gatewayRecord, PARITY } from "./several.ts";
import {
  b1Model,
  b2Model,
  LATER_DIGEST_TURN,
  leadModel,
  leadModelArchived,
  leadModelSteered,
  leadModelWithLaterDigest,
  STEERED_TURN,
  archivedLead,
  leadSession,
  previousLead,
  workerSessions,
  workspace,
  worktree,
} from "./sessions.ts";

const LOCAL = "local";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const host = (
  key: string,
  label: string,
  hostId: string,
  state: "connected" | "reconnecting"
): HostView => ({
  key,
  label,
  colour: null,
  alias: key === LOCAL ? null : key,
  kind: key === LOCAL ? "local" : "ssh",
  proofHarness: false,
  status: {
    state,
    failure: null,
    attempt: 0,
    since: Date.now() - 120_000,
    nextAttemptAt: null,
    host: {
      hostId: HostId.make(hostId),
      hostname: key,
      platform: "darwin-arm64",
      daemonVersion: "0.0.0",
      homeDir: "/Users/lucas",
      startedAt: "2026-09-29T00:00:00.000Z",
    },
    capabilities: Capability.literals,
    epoch: 1,
    latencyMs: null,
    lastSeenAt: null,
  },
});

const SCENES = [
  "lead",
  "menu",
  "focus",
  "handed",
  "handed-unmerged",
  "handed-menu",
  "handed-approved",
  "paused",
  "leaderless",
  "empty",
  "large",
  "handover",
  "stats",
  "completed",
  "setup",
  "setup-focus",
  "slugs",
  "tree",
  "digests",
  "failures",
  "steered",
  "startup",
  "asks-you",
  "chrome",
  "worst-one",
  "worst-80",
  "worst-failed",
  "worst-accepted",
  "worst-cycle",
  "worst-fan-in",
  "logbook",
  "logbook-lost",
  "logbook-feed",
  "logbook-long",
  "several",
  "several-completed",
  "loop-running",
  "loop-exited",
  "loop-capped",
  "loop-earlier",
  "loop-lint",
  "site",
  "navigator",
  "navigator-logbook",
  "navigator-ended",
  "lead-aside",
  "mission-control",
] as const;

type Scene = (typeof SCENES)[number];

/** C1 under the Navigator, with B1's Claim handed up: the Lead's verdicts it must not show. */
const navigatedRecord = () =>
  c1Record({ attempts: handedUpAttempts(), navigatorSessionId: NAVIGATOR });

const FIXED: Partial<Record<Scene, () => ConstellationRecord>> = {
  large: largeRecord,
  chrome: chromeRecord,
  failures: failuresRecord,
  ...worstRecords,
  several: gatewayRecord,
  "several-completed": gatewayRecord,
  "loop-running": loopRunningRecord,
  "loop-exited": loopExitedRecord,
  "loop-capped": loopCappedRecord,
  "loop-earlier": loopRunningRecord,
  "loop-lint": loopLintRecord,
  site: siteRecord,
  navigator: navigatedRecord,
  "navigator-logbook": navigatedRecord,
  // Released at completion: only who started the Lead still names the Navigator.
  "navigator-ended": () => c1Record({ state: "completed", attempts: completedAttempts() }),
  "mission-control": () => fixtureRecord(),
};

/** The Loop scenes fold group A, as Paper L1–L5 draw it. */
const LOOP_FOLDS = new Map([
  ["A · Map the attack surface", false],
  ["A · Read the module and its tests", false],
]);

const recordFor = (scene: Scene): ConstellationRecord => {
  const fixed = FIXED[scene];

  if (fixed !== undefined) return fixed();

  if (scene === "empty")
    return startedRecord(
      constellationOf({ state: "planning", tasks: [], attempts: [], pendingNotifications: [] }),
      3
    );

  if (scene === "handed" || scene === "handed-unmerged")
    return slugRecord({ attempts: handedUpAttempts() });

  if (scene === "handed-menu") return c1Record({ attempts: handedUpAttempts() });

  if (scene === "handed-approved") return slugRecord({ attempts: handedUpAttempts(true) });

  if (scene === "setup" || scene === "setup-focus") return setupRecord();

  if (scene === "asks-you") return slugRecord({ openQuestions: askedYou() });

  if (scene === "completed") return c1Record({ state: "completed", attempts: completedAttempts() });

  if (scene === "digests") {
    const record = slugRecord();
    const [first] = record.digests;

    return first === undefined
      ? record
      : {
          ...record,
          digests: [
            ...record.digests,
            {
              ...first,
              turnId: TurnId.make(LATER_DIGEST_TURN),
              revision: first.revision + 2,
              items: first.items.slice(1, 2),
              audit: {
                key: "preview",
                working: [TaskId.make("B2")],
                gates: [TaskId.make("G2")],
                lead: true,
              },
            },
          ],
        };
  }

  if (scene === "steered") {
    const record = slugRecord();
    const [first] = record.digests;

    return first === undefined
      ? record
      : {
          ...record,
          digests: [
            ...record.digests,
            {
              ...first,
              turnId: TurnId.make(STEERED_TURN),
              steered: true,
              at: new Date().toISOString(),
            },
          ],
        };
  }

  return slugRecord(scene === "paused" ? { state: "paused" } : {});
};

/** Group A is done; folding it keeps B7 and B8 in view. */
const SETUP_FOLDS = new Map([["A · Events and decider", false]]);

/** A and B folded, so the slug ids in "daemon" and "desktop" are in view. */
const SLUG_FOLDS = new Map([
  ["A · Events and decider", false],
  ["B · Spec and tools", false],
]);

/** A, B and daemon folded, so the F tree and its blocked Tasks are in view. */
const TREE_FOLDS = new Map([
  ["A · Events and decider", false],
  ["B · Spec and tools", false],
  ["daemon", false],
]);

const UI: Readonly<Record<Scene, Partial<LeadUi> & { readonly tab?: LeadTab }>> = {
  lead: {},
  "asks-you": {},
  digests: {},
  failures: {},
  steered: {},
  startup: { selected: "task:B2" },
  menu: { selected: "task:B1", menu: "task:B1" },
  focus: { focus: { kind: "task", taskId: "B1" }, selected: "task:B1" },
  handed: { focus: { kind: "task", taskId: "B1" }, selected: "task:B1" },
  "handed-unmerged": {
    focus: { kind: "task", taskId: "B1" },
    selected: "task:B1",
    review: { attemptId: "att-B1-1", mode: "accept" },
  },
  "handed-menu": { selected: "task:B1", menu: "task:B1" },
  "handed-approved": { focus: { kind: "task", taskId: "B1" }, selected: "task:B1" },
  paused: {},
  leaderless: {},
  empty: {},
  large: { selected: "task:C5" },
  handover: { focus: { kind: "handover", revision: 37 }, selected: "handover:37" },
  stats: { stats: true },
  completed: {},
  setup: { selected: "task:B8", folds: SETUP_FOLDS },
  "setup-focus": {
    focus: { kind: "task", taskId: "B8" },
    selected: "task:B8",
    folds: SETUP_FOLDS,
  },
  slugs: { selected: "task:email-validator", folds: SLUG_FOLDS },
  tree: { selected: "task:F2", folds: TREE_FOLDS },
  chrome: {},
  "worst-one": {},
  "worst-80": {},
  "worst-failed": {},
  "worst-accepted": {},
  "worst-cycle": {},
  "worst-fan-in": {},
  logbook: { tab: "logbook", selected: "task:B1" },
  "logbook-lost": { tab: "logbook", selected: "task:B5" },
  "logbook-feed": { tab: "logbook" },
  "logbook-long": { tab: "logbook", selected: "task:B1", focus: { kind: "task", taskId: "B1" } },
  several: {},
  "several-completed": {
    shown: {
      id: PARITY,
      known: new Set([...formerRecords(), gatewayRecord()].map((r) => r.constellation.id)),
    },
  },
  "loop-running": { folds: LOOP_FOLDS },
  "loop-exited": { folds: LOOP_FOLDS },
  "loop-capped": { folds: LOOP_FOLDS },
  "loop-earlier": { folds: LOOP_FOLDS, rounds: new Map([["L1", 1]]), selected: "parent:L1" },
  "loop-lint": { folds: LOOP_FOLDS },
  site: {},
  navigator: { selected: "task:B1" },
  "navigator-logbook": { tab: "logbook", selected: "task:B1" },
  "navigator-ended": {},
  "lead-aside": {},
  "mission-control": {},
};

const LEADS = new Map<Scene, () => SessionModel>([
  ["digests", leadModelWithLaterDigest],
  ["steered", leadModelSteered],
  ["leaderless", leadModelArchived],
]);

const stateFor = (record: ConstellationRecord, scene: Scene): AppState => {
  if (scene === "site") return siteState(record);

  const navigating = scene.startsWith("navigator");

  const ownLead = scene === "leaderless" ? archivedLead : leadSession;

  const sessions = [
    ...(navigating ? [navigatorSession, navigatedLead] : [ownLead]),
    previousLead,
    ...(scene === "startup" ? workerSessions.map(withStartupSetups) : workerSessions),
    ...setupSessions,
    ...(scene.startsWith("loop-") ? loopSessions : []),
    ...(scene === "mission-control" ? fixtureWorkers() : []),
  ];

  const lead = (LEADS.get(scene) ?? leadModel)();

  const open: ReadonlyArray<SessionModel> = [
    lead,
    b1Model(),
    b2Model(),
    b8Model(),
    ...(navigating ? [navigatorModel()] : []),
  ];

  return {
    ...initialState,
    hosts: [
      host(LOCAL, "Vega Studio", STUDIO, "connected"),
      host("devbox", "devbox", DEVBOX, "reconnecting"),
    ],
    hostModels: {
      [LOCAL]: {
        ...modelFromSnapshot({
          sequence: Sequence.make(90),
          workspaces: [workspace],
          worktrees: [worktree],
          sessions: sessions.map((session) => ({
            session,
            pendingApprovals: scene === "mission-control" ? fixtureApprovals(session.id) : [],
            lastTurnPreview: null,
            subagents: [],
          })),
        }),
        synchronized: true,
      },
    },
    sessions: Object.fromEntries(
      open.flatMap((m) => (m.session === null ? [] : [[sessionKey(LOCAL, m.session.id), m]]))
    ),
    constellations: {
      [LOCAL]: constellationsOf(
        scene.startsWith("several") ? [...formerRecords(), record] : [record]
      ),
    },
  };
};

/** Mission Control's 120-Task fixture (ENG-1359): its workers' sessions, D1's approval included. */
const fixtureWorkers = () =>
  [...fixtureSessions().values()].flatMap((e) => (e.session.id === LEAD ? [] : [e.session]));

const fixtureApprovals = (id: string) => fixtureSessions().get(id)?.pendingApprovals ?? [];

const constellationsOf = (records: ReadonlyArray<ConstellationRecord>) => ({
  listed: new Map(
    records.map((r) => [r.constellation.id, constellationSummaryOf(r.constellation)])
  ),
  byId: new Map(records.map((r) => [r.constellation.id, r])),
});

const bridge: PolarisApi = {
  request: (method) =>
    // SAFETY: only constellation.stats is answered, with its own output type.
    Promise.resolve(
      (method === "constellation.stats"
        ? { ok: true, value: statsFixture(37) }
        : { ok: false, error: { code: "Unsupported", message: "preview" } }) as never
    ),
  subscribe: (kind, input, listener) =>
    kind === "constellation.logbook"
      ? // SAFETY: the Logbook feed's listener takes its own pages.
        subscribeLogbook(input as { readonly taskId?: string }, listener as never)
      : () => undefined,
  onAppEvent: () => () => undefined,
};

const setPreviewSignals = (scene: Scene) => {
  if (scene === "site") {
    setSignals({ workers: SITE_SIGNALS, receipts: SITE_RECEIPTS, leadContext: new Map() });

    return;
  }

  setSignals({
    workers: new Map<string, Partial<WorkerFacts>>([
      [
        "att-B2-1",
        {
          subagents: [
            {
              id: "sa-b2",
              title: "Read the MCP SDK's transport docs",
              agent: "Explore",
              since: ago(3),
            },
          ],
        },
      ],
      ["att-B3-1", { activity: { kind: "lease", resource: "bench", holder: "B2", since: ago(2) } }],
      [
        "att-C4-1",
        { activity: { kind: "command", text: "bun test apps/daemon/src/mcp", since: ago(1) } },
      ],
      // Later entries win: the failures scene's B2 has no Turn in flight.
      ...(scene === "failures" ? FAILURE_SIGNALS : []),
      ...(scene === "startup" ? STARTUP_SIGNALS : []),
    ]),
    receipts: new Map([
      ["i-spec", { command: "bun run spec", exitCode: 0 }],
      ["i-tests", { command: "bun test …/verification", exitCode: 0 }],
      ["i-trace", { command: "trace validation · handover.ndjson", exitCode: 1 }],
      ["i-g1-test", { command: "bun run test", exitCode: 0 }],
      ["i-g1-spec", { command: "bun run spec", exitCode: 0 }],
    ]),
    leadContext: new Map(),
  });
};

const sceneOf = (hash: string): Scene => {
  const name = hash.replace(/^#constellation\//, "");

  return SCENES.find((s) => s === name) ?? "lead";
};

/** Mounts the real shell with the Lead selected and the scene's tab state. */
export const mountConstellationPreview = (root: HTMLElement, hash: string) => {
  const scene = sceneOf(hash);
  const store = createStore<AppState>(() => stateFor(recordFor(scene), scene));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: (density) => store.setState({ density }),
    setAppearance: ({ density, theme }) => store.setState({ density, theme }),
  };

  const navigation = createNavigation({ app: store, storage: null });

  standInBridge(bridge);
  resetLogbook();

  if (scene === "logbook-long") addLongEntries();
  installConstellationClient(fakeClient(store, { unmerged: scene === "handed-unmerged" }));
  setPreviewSignals(scene);
  const lead = scene === "site" ? SITE_LEAD : LEAD;
  // The Navigator's scenes open its session: its Output shows the Lead's tabs.
  const shown = scene.startsWith("navigator") ? NAVIGATOR : lead;

  const { tab, ...ui } = UI[scene];

  patchLeadUi(leadKey(LOCAL, lead), () => ui);
  showLeadTab(LOCAL, shown, tab ?? "constellation");
  navigation.actions.selectSession({ hostKey: LOCAL, sessionId: shown });
  showOutput({ hostKey: LOCAL, workspaceId: scene === "site" ? SITE_WORKSPACE : WORKSPACE }, shown);

  const commands = createCommandRegistry({ platform: "mac" });

  createRoot(root).render(<App value={{ connection, navigation, commands }} />);

  // Output moves to its last tab with no click, as an agent opening a tool does.
  if (scene === "lead-aside") setTimeout(() => pickTab(LOCAL, lead, "aside"), 800);

  return connection.setDensity;
};
