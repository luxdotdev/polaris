import { profileAttach } from "./profileAttachScene.ts";
/**
 * The session view on fixtures, for screenshots against Paper
 * (`scripts/sessionScreens.ts`): `#preview/<scene>` renders the shell with one
 * scene selected, on a stand-in bridge and store, no Daemon involved. Its own chunk.
 */
import {
  Capability,
  ContextUsage,
  HARNESS_CATALOGUE,
  type HarnessStatus,
  HostId,
  Sequence,
  UsageStreamItem,
  Workspace,
  WorkspaceId,
  Worktree,
  SessionId,
} from "@polaris/protocol";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand/vanilla";
import { setClientPlatform } from "../../../../shared/platform.ts";
import type {
  HostView,
  PolarisApi,
  RequestInput,
  RequestMethod,
  Result,
  SubscriptionKind,
} from "../../../../shared/api.ts";
import { modelFromSnapshot } from "../../../store/hostModel.ts";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { App } from "../../../app/App.tsx";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createDocsLinkOpener } from "../../../routes/docsLink.ts";
import { createNavigation, type Navigation } from "../../../routes/navigation.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { standInBridge } from "../../bridge.ts";
import { patchSessionUi, uiKey } from "../state.ts";
import { COMMANDS, FAST_COMMAND } from "./commands.ts";
import {
  approval,
  attachments,
  failed,
  interrupted,
  long,
  markdown,
  planning,
  steer,
  order,
  steerOutbox,
  subagents,
  workspace,
  workspaceId,
  worktree,
} from "./fixtures.ts";
import { fanOut } from "./fanOutScene.ts";
import { didntStop, stopping } from "./stoppingScene.ts";
import { suggestedReply } from "./suggestedReplyScene.ts";
import { scheduled, scheduleGrant, withSchedules } from "./scheduledScene.ts";
import { items as itemsScene } from "./itemsScene.ts";
import { tools as toolsScene } from "./toolsScene.ts";
import { polarisTools, PREVIEW_NOTICE } from "./polarisScene.ts";
import { codeStreamDone, codeStreaming } from "./codeStreamScene.ts";
import { question, questionMarkdown } from "./questionScene.ts";
import { secret, secretPair } from "./secretScene.ts";
import { startTurnWork, turnWork, turnWorkLive } from "./turnWorkScene.ts";
import { SHARED_SESSION_ID, shared, sharedDraft, sharedRecall } from "./sharedScene.ts";
import {
  isSharingScene,
  SHARING_SCENES,
  sharingAnswer,
  sharingFeed,
  startSharingScene,
  teammateState,
} from "../../sharing/preview/scene.ts";
import { pickTab } from "../output/front/index.ts";
import { findTrace, fixtureSnapshot } from "../../traces/preview/fixtureApi.ts";
import { tracesOutput } from "./tracesOutputScene.ts";
import { todosAntigravity, todosLong } from "./todosScene.ts";
import { ASIDE_SCENES, prepareAsideScene } from "./asideScene.ts";
import { mountSchedulePreview, scheduleSceneOf } from "../../schedule/preview/scene.tsx";
import { showOutput } from "../output/actions.ts";
import { dataApproval } from "./dataApprovalScene.ts";
import { dataWrite, dataWriteFeed, dataWriteSchemaDiff, dataWriteWorst } from "./dataWriteScene.ts";
import { visualizations, visualizations30 } from "./visualizationScene.ts";
import { background, waitingSidebar } from "./background.ts";
import { MODELS } from "./fixtureData.ts";
import { recordBanner } from "../banners.ts";
import { isSteerRecallScene, previewDispatch, STEER_RECALL_SCENES } from "./steerRecallScene.ts";
import {
  daybreakFolder,
  daybreakState,
  isSecurityScene,
  SECURITY_SCENES,
  securityModels,
} from "./securityScene.ts";
import { WORST_SCENES, worstState } from "./worstScene.ts";
import { isUsage, LIMITS, LOW_USAGE_SCENES, lowUsageLimits, usageLimits } from "./usageScene.ts";
import { SHARED_CHECKOUT, SHARED_CHECKOUT_SCENES, sceneDiff } from "./sharedCheckoutScene.ts";
import { SITE_SCENES, type SiteScene, siteState } from "./siteScene.ts";
import {
  WORST_CONVERSATION_SCENES,
  type WorstConversationScene,
  worstConversationState,
  worstModels,
  worstOutbox,
} from "./worstConversation.ts";

const HOST = "local";

const host: HostView = {
  key: HOST,
  label: "Vega Studio",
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
      homeDir: "/Users/lucas",
      startedAt: "2026-09-29T00:00:00.000Z",
    },
    capabilities: Capability.literals,
    epoch: 1,
    latencyMs: null,
    lastSeenAt: null,
  },
};

/** "This PC": the native Windows Daemon, just upgraded (ENG-302). No language tools yet. */
const windowsHost = (): HostView => ({
  ...host,
  label: "This PC",
  status: {
    ...host.status,
    host: {
      hostId: HostId.make("h-desktop"),
      startedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
      hostname: "ada-desktop",
      platform: "windows-x64",
      daemonVersion: "0.2.1",
      homeDir: "C:\\Users\\lucas",
      previousStop: {
        reason: "upgrade",
        fromVersion: "0.2.0",
        at: new Date(Date.now() - 3 * 60_000).toISOString(),
      },
    },
    capabilities: Capability.literals.filter((c) => !c.startsWith("languages")),
  },
});

const WINDOWS_REPO = "C:\\Users\\lucas\\code\\polaris";

const windowsWorkspace = new Workspace({
  id: workspace.id,
  path: WINDOWS_REPO,
  name: workspace.name,
  isGitRepo: true,
  worktreeRoot: `${WINDOWS_REPO}.worktrees`,
  hidden: false,
  registeredAt: workspace.registeredAt,
});

const windowsWorktree = new Worktree({
  id: worktree.id,
  workspaceId: worktree.workspaceId,
  path: WINDOWS_REPO,
  branch: worktree.branch,
  head: worktree.head,
  createdBySessionId: null,
  isMain: true,
});

/** The planning session at rest, before its todo list; its context at 95% on `low-usage-context`. */
const lowUsage = (scene: (typeof LOW_USAGE_SCENES)[number]): SessionModel => {
  const full = scene === "low-usage-context";
  const m = planning();
  const s = m.session;

  if (s === null) return m;

  const contextUsage = full
    ? new ContextUsage({ usedTokens: 190_000, windowTokens: 200_000 })
    : s.contextUsage;

  const id = SessionId.make(`s-${scene}`);

  return {
    ...m,
    turns: m.turns.slice(0, -1),
    session: { ...s, id, title: "Session rows v3", state: "idle", contextUsage },
  };
};

const SCENES = {
  session: planning,
  items: itemsScene,
  tools: toolsScene,
  approval,
  question,
  "question-markdown": questionMarkdown,
  secret,
  "secret-pair": secretPair,
  "data-approval": dataApproval,
  "profile-attach": profileAttach,
  "data-write": dataWrite,
  "data-write-worst": dataWriteWorst,
  interrupted,
  failed,
  long,
  markdown,
  "code-stream": codeStreaming,
  "code-stream-done": codeStreamDone,
  steer,
  attachments,
  subagents,
  // The same Subagents on a Harness that can't stop one (ENG-1142).
  "subagents-unstoppable": subagents,
  "fan-out": fanOut,
  stopping,
  "didnt-stop": didntStop,
  "suggested-reply": suggestedReply,
  scheduled,
  "schedule-grant": scheduleGrant,
  background,
  order,
  polaris: polarisTools,
  visualizations,
  "visualizations-30": visualizations30,
  "traces-output": tracesOutput,
  shared,
  "shared-recall": sharedRecall,
  "todos-antigravity": () => todosAntigravity(),
  "todos-long": todosLong,
  "turn-work": turnWork,
  "turn-work-live": turnWorkLive,
  ...SHARED_CHECKOUT,
  ...Object.fromEntries(LOW_USAGE_SCENES.map((name) => [name, () => lowUsage(name)])),
} as const;

const SCENE_NAMES = [
  "session",
  "items",
  "tools",
  "approval",
  "question",
  "question-markdown",
  "secret",
  "secret-pair",
  "data-approval",
  "profile-attach",
  "data-write",
  "data-write-worst",
  "interrupted",
  "failed",
  "long",
  "markdown",
  "code-stream",
  "code-stream-done",
  "steer",
  "attachments",
  "subagents",
  "subagents-unstoppable",
  "fan-out",
  "stopping",
  "didnt-stop",
  "suggested-reply",
  "scheduled",
  "schedule-grant",
  "background",
  "order",
  "polaris",
  "visualizations",
  "visualizations-30",
  "traces-output",
  "shared",
  "shared-recall",
  "todos-antigravity",
  "todos-long",
  "turn-work",
  "turn-work-live",
  ...SHARED_CHECKOUT_SCENES,
  ...LOW_USAGE_SCENES,
  "new",
  "new-docs",
  "new-docs-kept",
  "setup",
  "none-ready",
  "usage-2",
  "usage-3",
  "no-host",
  "windows",
  "data-output",
  "missing-workspace",
  ...WORST_SCENES,
  ...WORST_CONVERSATION_SCENES,
  ...SHARING_SCENES,
  ...SECURITY_SCENES,
  ...STEER_RECALL_SCENES,
  ...SITE_SCENES,
  ...ASIDE_SCENES,
] as const;

type Scene = (typeof SCENE_NAMES)[number];

/** These open every Turn; the long one so scrolling crosses thousands of rows. */
const OPEN_SCENES = /^(attachments|background|polaris|shared|long|turn-work(-live)?)$/;

/** The Session context card's footer: "3.8M tokens · ~$4.12 · 91% read from cache". */
const SESSION_BUCKET = {
  hour: "2026-10-11T09:00:00.000Z",
  harness: "claude",
  model: "claude-opus-5",
  sessionId: null,
  tokens: {
    input: 230_000,
    cacheRead: 3_300_000,
    cacheWrite: 96_000,
    output: 174_000,
    reasoning: 0,
    cacheWrite1h: 0,
  },
  reportedCost: null,
  longContext: [],
};

/** The scene's Models, and for the security scenes the account's gated access. */
const previewModels = (scene: Scene, harness: "claude" | "codex") => {
  if (isSecurityScene(scene)) return securityModels(scene, harness);

  return { models: scene.startsWith("worst-") ? worstModels(harness) : MODELS[harness] };
};

const harnessOf = (input: RequestInput<RequestMethod>) =>
  "harness" in input && input.harness === "codex" ? "codex" : "claude";

type Probe = readonly [status: HarnessStatus, version: string | null];

/**
 * What each scene's Host has: mostly ready; on "setup" a sign-in and not-installed ones;
 * on "none-ready" nothing ready (an outdated Claude Code, below the floor).
 */
const HOSTS: Readonly<Record<"default" | "setup" | "none-ready", Readonly<Record<string, Probe>>>> =
  {
    default: {
      claude: ["ready", "2.1.283"],
      codex: ["ready", "0.157.1"],
      opencode: ["ready", "1.18.33"],
      antigravity: ["outdated", "1.5.0"],
      copilot: ["not-installed", null],
    },
    setup: {
      claude: ["ready", "2.1.283"],
      codex: ["needs-sign-in", "0.157.1"],
      opencode: ["not-installed", null],
      antigravity: ["outdated", "1.5.0"],
      copilot: ["not-installed", null],
    },
    "none-ready": {
      claude: ["outdated", "2.0.9"],
      codex: ["not-installed", null],
      opencode: ["needs-sign-in", "1.18.33"],
      antigravity: ["not-installed", null],
      copilot: ["not-installed", null],
    },
  };

const hostFor = (scene: Scene) =>
  HOSTS[scene === "setup" || scene === "none-ready" ? scene : "default"];

const ALL_MODES = ["plan", "supervised", "auto-edits", "auto", "full-access"] as const;

/** As the Daemon reports them: Cursor CLI refuses supervised (ENG-1052), fx plan and auto-edits (ENG-1252). */
const REFUSING_MODES = new Map<string, ReadonlyArray<(typeof ALL_MODES)[number]>>([
  ["cursor", ["plan", "auto-edits", "auto", "full-access"]],
  ["fx", ["supervised", "auto", "full-access"]],
]);

const availability = (scene: Scene) => {
  const probes = hostFor(scene);
  const absent: Probe | null = scene === "none-ready" ? ["not-installed", null] : null;

  return {
    harnesses: HARNESS_CATALOGUE.map((entry) => {
      const [status, version] = probes[entry.kind] ?? absent ?? ["ready", entry.minVersion];

      return {
        harness: entry.kind,
        status,
        version,
        minVersion: entry.minVersion,
        signInKind: status === "ready" && entry.kind === "claude" ? "Claude Max" : null,
        detail: null,
        signInArgv: status === "not-installed" ? null : [...entry.setup.signInCommand],
        permissionModes: REFUSING_MODES.get(entry.kind) ?? ALL_MODES,
      };
    }),
    checkedAt: "2026-09-30T00:00:00.000Z",
  };
};

/** The feeds the session view opens: availability and Plan Limits, sent once. */
const feed = (scene: Scene, kind: SubscriptionKind): ReadonlyArray<unknown> => {
  const sharing = sharingFeed(scene, kind, SHARED_SESSION_ID);

  if (sharing !== null) return sharing;

  if (kind === "harness.availability") return [availability(scene)];

  if (kind === "usage" && isUsage(scene))
    return usageLimits(scene).map((limit) =>
      UsageStreamItem.cases.PlanLimitChanged.make({ limit })
    );

  if (scene.startsWith("site") && kind !== "plan-limits") return [];

  if (kind === "data.sources.watch" || kind === "data.queryLog.watch") return dataWriteFeed(kind);

  if (kind === "traces.watch") return [fixtureSnapshot("traces")];

  if (kind !== "plan-limits") return [];
  const limits = scene.startsWith("low-usage") ? lowUsageLimits(scene) : LIMITS;

  return limits.map((limit) => UsageStreamItem.cases.PlanLimitChanged.make({ limit }));
};

const answerScene = (
  scene: Scene,
  method: RequestMethod,
  input: RequestInput<RequestMethod>
): Result<unknown> => {
  if (method === "harness.availability") return { ok: true, value: availability(scene) };

  if (method === "harness.models") {
    const harness = harnessOf(input);

    return {
      ok: true,
      value: {
        harness,
        ...previewModels(scene, harness),
        switchesModel: true,
        backgroundsCommands: true,
        stopsSubagents: scene !== "subagents-unstoppable",
        fetchedAt: "",
      },
    };
  }

  if (method === "harness.commands") {
    return {
      ok: true,
      value: {
        harness: harnessOf(input),
        cwd: "",
        commands: harnessOf(input) === "codex" ? [...COMMANDS, FAST_COMMAND] : COMMANDS,
        fetchedAt: "",
      },
    };
  }

  if (method === "git.diff") return { ok: true, value: sceneDiff(scene) };

  if (method === "dispatch")
    // SAFETY: `method` is "dispatch", so `input` is that request's input.
    return { ok: true, value: previewDispatch(scene, input as RequestInput<"dispatch">) };

  if (method === "usage.query") {
    const forSession = "sessionId" in input && input.sessionId !== null;

    return {
      ok: true,
      value: {
        report: {
          buckets: forSession ? [SESSION_BUCKET] : [],
          indexedAt: null,
          indexing: false,
        },
        estimates: forSession ? [{ estimatedUsd: 4.12, unpricedTokens: 0 }] : [],
        pricesFetchedAt: null,
      },
    };
  }

  return { ok: false, error: { code: "Unsupported", message: "preview" } };
};

const answer = (
  scene: Scene,
  method: RequestMethod,
  input: RequestInput<RequestMethod>
): Result<unknown> =>
  sharingAnswer(method, input, SHARED_SESSION_ID) ?? answerScene(scene, method, input);

const images = new Map<string, Promise<Result<unknown>>>();

/** One stand-in per size, so the preview's own drawing doesn't weigh on scroll measurements. */
const fixtureImage = (path: string): Promise<Result<unknown>> => {
  const key = path.includes("a1") ? "a1" : path.includes("a2") ? "a2" : "other";
  const known = images.get(key);

  if (known !== undefined) return known;
  const made = drawImage(path);

  images.set(key, made);

  return made;
};

/** A stand-in for a staged image: a gradient with its name, at the path's stored size. */
const drawImage = async (path: string): Promise<Result<unknown>> => {
  const [w, h] = path.includes("a1") ? [1440, 900] : path.includes("a2") ? [600, 800] : [800, 600];
  const canvas = new OffscreenCanvas(w, h);
  const g = canvas.getContext("2d");

  if (g !== null) {
    const fill = g.createLinearGradient(0, 0, w, h);

    fill.addColorStop(0, "#2a3350");
    fill.addColorStop(1, "#7b8bb8");
    g.fillStyle = fill;
    g.fillRect(0, 0, w, h);
    g.fillStyle = "#f4f5f7";
    g.font = `${Math.round(h / 10)}px sans-serif`;
    g.fillText(path.split("/").at(-1) ?? "", w / 20, h / 2);
  }

  const blob = await canvas.convertToBlob({ type: "image/png" });
  const bytes = new Uint8Array(await blob.arrayBuffer());

  return {
    ok: true,
    value: { size: bytes.length, mimeType: "image/png", content: { kind: "bytes", bytes } },
  };
};

/** The data write scene's schema diff, for the Turn asked about. */
const answerData = (
  scene: Scene,
  method: RequestMethod,
  input: RequestInput<RequestMethod>
): Result<unknown> => {
  if (method === "traces.get" && "traceId" in input) return findTrace("traces", input.traceId);

  if (method !== "data.schemaDiff") return answer(scene, method, input);
  const turn = "turn" in input ? input.turn : undefined;

  return { ok: true, value: dataWriteSchemaDiff(turn) };
};

const bridgeFor = (scene: Scene): PolarisApi => ({
  // SAFETY: fixture answers match RequestOutputs for the methods the session feature calls.
  request: (method, input) =>
    // Frames load through the real main process when there is one, under its frame CSP.
    (method === "visualization.serve" && "polaris" in window
      ? window.polaris.request(method, input)
      : method === "files.read" && "path" in input && input.path.endsWith(".png")
        ? fixtureImage(input.path)
        : Promise.resolve(answerData(scene, method, input))) as never,
  subscribe: (kind, _input, listener) => {
    // SAFETY: each fixture feed's items match SubscriptionItems for its kind.
    const items = feed(scene, kind) as never;
    const deliver = () => listener.items(items);

    if (feed(scene, kind).length > 0) queueMicrotask(deliver);

    return () => undefined;
  },
  onAppEvent: () => () => undefined,
});

const stateFor = (
  models: ReadonlyArray<SessionModel>,
  windows = false,
  folder = workspace,
  others: ReadonlyArray<Workspace> = []
): AppState => {
  return {
    ...initialState,
    hosts: [windows ? windowsHost() : host],
    hostModels: {
      [HOST]: {
        ...modelFromSnapshot({
          sequence: Sequence.make(90),
          workspaces: [windows ? windowsWorkspace : folder, ...others],
          worktrees: [windows ? windowsWorktree : worktree],
          sessions: models.flatMap((m) =>
            m.session === null
              ? []
              : [
                  {
                    session: m.session,
                    pendingApprovals: m.pendingApprovals,
                    lastTurnPreview: m.turns.at(-1)?.turn.prompt ?? null,
                    subagents: [],
                  },
                ]
          ),
        }),
        synchronized: true,
      },
    },
    sessions: Object.fromEntries(
      models.flatMap((m) => (m.session === null ? [] : [[sessionKey(HOST, m.session.id), m]]))
    ),
  };
};

const sceneOf = (hash: string): Scene => {
  const name = hash.replace(/^#preview\//, "");

  return SCENE_NAMES.find((n) => n === name) ?? "session";
};

/** Output open on the Data tab (the Turn with the pending write) or the Traces tab. */
const showSceneOutput = (scene: Scene, sessionId: SessionId) => {
  if (!/^(data-output|traces-output|shared|shared-checkout.*)$/.test(scene)) return;
  showOutput({ hostKey: HOST, workspaceId }, sessionId);

  if (scene.startsWith("shared")) return scene === "shared" ? sharedDraft(HOST) : undefined;

  pickTab(HOST, sessionId, scene === "data-output" ? "data" : "traces");
};

/** `windows` shows the default session, on "This PC". */
const modelScene = (scene: Scene): Scene => {
  if (scene === "windows" || scene === "missing-workspace") return "session";

  if (scene === "security") return "markdown";

  if (daybreakFolder(scene) !== null) return "failed";

  if (isSharingScene(scene)) return "shared";

  if (isSteerRecallScene(scene)) return "steer";

  return scene === "data-output" ? "data-write" : scene;
};

const previewPlatform = (scene: Scene) => {
  if (scene === "windows") setClientPlatform("win32");
};

/** A Workspace whose folder was deleted on its Host (ENG-1152). */
const missingWorkspace = new Workspace({
  id: WorkspaceId.make("w-next"),
  name: "next.js",
  path: "/Users/lucas/code/next.js",
  isGitRepo: true,
  worktreeRoot: "/Users/lucas/code/next.js.worktrees",
  hidden: false,
  registeredAt: workspace.registeredAt,
  missing: true,
});

/** The fixture store; for the Teammate's scene, the shown session moves to the owner's Host. */
const sceneState = (
  scene: Scene,
  models: ReadonlyArray<SessionModel>,
  noHost: boolean
): AppState => {
  if (noHost) return { ...initialState, hostsListed: true };

  const folder = scene.startsWith("new-docs")
    ? new Workspace({
        id: workspaceId,
        name: "home",
        path: "/Users/lucas",
        isGitRepo: false,
        worktreeRoot: "/Users/lucas.worktrees",
        hidden: false,
        registeredAt: workspace.registeredAt,
      })
    : (daybreakFolder(scene) ?? workspace);

  const base = stateFor(
    scene.startsWith("new-docs") ? [] : models,
    scene === "windows",
    folder,
    scene === "missing-workspace" ? [missingWorkspace] : []
  );

  const shown = models[SCENE_NAMES.indexOf(modelScene(scene))];

  if (scene === "scheduled") return withSchedules(base, HOST);

  if (daybreakFolder(scene) !== null) return daybreakState(scene, base, shown?.session?.id);

  return scene === "shared-teammate" && shown !== undefined
    ? teammateState(base, shown, host)
    : base;
};

const startSharing = (
  scene: Scene,
  sessionId: SessionId,
  select: Parameters<typeof startSharingScene>[3]
) => {
  if (isSharingScene(scene)) startSharingScene(scene, HOST, sessionId, select);
};

const openDocsPreview = (navigation: Navigation, scene: Scene) => {
  if (!scene.startsWith("new-docs")) return;

  if (scene === "new-docs-kept") {
    patchSessionUi(uiKey(HOST, `new:${workspaceId}`), () => ({
      draft: "Review my changes before committing.",
    }));
  }

  void createDocsLinkOpener(
    navigation,
    () => Promise.resolve({ ok: true, workspaceId }),
    console.warn
  )("install", HOST, () => true);
};

/**
 * Mounts the real shell on fixtures, with the scene's session (or the new-session page)
 * selected. Returns the density setter, for View → Density to reach the fixture store.
 */
const mountSessionPreview = (root: HTMLElement, hash: string) => {
  const scene = sceneOf(hash);
  const worst = WORST_SCENES.find((name) => name === scene);

  if (worst !== undefined) return mountWorst(root, worstState(worst), "session");
  const conversation = WORST_CONVERSATION_SCENES.find((name) => name === scene);

  if (conversation !== undefined)
    return mountWorst(root, worstConversationState(conversation, host), conversation);
  const site = SITE_SCENES.find((name) => name === scene);

  if (site !== undefined) return mountWorst(root, siteState(site), site);
  // Sidebar-only sessions follow the scenes, so a scene's index still finds its model.
  const models = [...Object.values(SCENES), ...waitingSidebar].map((make) => make());

  // No Host at all, as on a Windows PC before one is added: the first-run stage.
  const noHost = scene === "no-host";

  const store = createStore<AppState>(() => sceneState(scene, models, noHost));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: (density) => store.setState({ density }),
    setAppearance: ({ density, theme }) => store.setState({ density, theme }),
  };

  const navigation = createNavigation({ app: store, storage: null });

  const isNew =
    scene === "new" ||
    scene.startsWith("new-docs") ||
    scene === "setup" ||
    scene === "none-ready" ||
    scene === "security-new" ||
    scene === "security-denied";

  const aside = prepareAsideScene(scene, { hostKey: HOST, workspaceId }, store, (extra) =>
    stateFor([...models, extra])
  );

  const shown = aside ?? (isNew ? null : models[SCENE_NAMES.indexOf(modelScene(scene))]);

  standInBridge(bridgeFor(scene));
  previewPlatform(scene);

  if (noHost) setClientPlatform("win32");
  else if (shown?.session == null) {
    navigation.actions.selectWorkspace({ hostKey: HOST, workspaceId });
    navigation.actions.startNewSession();
  } else {
    navigation.actions.selectSession({ hostKey: HOST, sessionId: shown.session.id });
  }

  openDocsPreview(navigation, scene);

  if ((scene === "steer" || isSteerRecallScene(scene)) && shown?.session != null) {
    const key = uiKey(HOST, shown.session.id);
    const turnId = shown.turns.at(-1)?.turn.id ?? "";

    const outbox = steerOutbox(turnId);

    // ↑ takes the newest: leave only the steers, so it reaches the one still on its way.
    patchSessionUi(key, () => ({
      outbox: scene === "steer" ? outbox : outbox.filter((e) => e.kind === "steer"),
    }));
  }

  // Main's record of the notify call's banner, which the preview has no main process to send.
  if (scene === "polaris" && shown?.session != null)
    recordBanner({
      hostKey: HOST,
      sessionId: shown.session.id,
      id: "n1",
      ...PREVIEW_NOTICE,
      banner: "shown",
    });

  if (OPEN_SCENES.test(scene) && shown?.session != null) {
    const folds = { chosen: new Map(), openFrom: shown.turns[0]?.turn.id ?? null };

    patchSessionUi(uiKey(HOST, shown.session.id), () => ({ folds }));
  }

  if (shown?.session != null) {
    showSceneOutput(scene, shown.session.id);
    startSharing(scene, shown.session.id, navigation.actions.selectSession);
    startTurnWork(scene, store, sessionKey(HOST, shown.session.id));
  }

  if (isUsage(scene)) navigation.actions.openSettings("usage");

  const commands = createCommandRegistry({ platform: "mac" });

  createRoot(root).render(<App value={{ connection, navigation, commands }} />);

  return connection.setDensity;
};

/** The New schedule page's scenes (features/schedule/preview), else the session view's. */
export const mountPreview = (root: HTMLElement, hash: string) => {
  const schedule = scheduleSceneOf(hash);

  return schedule === null ? mountSessionPreview(root, hash) : mountSchedulePreview(root, schedule);
};

/** The break-UI scenes (worstScene.ts): the selected Workspace's first session, or its page. */
const mountWorst = (
  root: HTMLElement,
  { state, hostKey, shown }: ReturnType<typeof worstState>,
  scene: "session" | WorstConversationScene | SiteScene
) => {
  // Navigation follows the Host feed, so the bar's mode is decided once the state arrives.
  const store = createStore<AppState>(() => initialState);

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: (density) => store.setState({ density }),
    setAppearance: ({ density, theme }) => store.setState({ density, theme }),
  };

  const navigation = createNavigation({ app: store, storage: null });

  standInBridge(bridgeFor(scene));
  store.setState(state);

  if (scene === "worst-turns" && shown !== null)
    patchSessionUi(uiKey(hostKey, shown), () => ({ outbox: worstOutbox() }));

  if (shown === null) {
    navigation.actions.selectWorkspace({ hostKey, workspaceId });
    navigation.actions.startNewSession();
  } else navigation.actions.selectSession({ hostKey, sessionId: shown });

  const commands = createCommandRegistry({ platform: "mac" });

  createRoot(root).render(<App value={{ connection, navigation, commands }} />);

  return connection.setDensity;
};
