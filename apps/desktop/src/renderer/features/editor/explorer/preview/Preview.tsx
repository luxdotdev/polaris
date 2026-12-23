/**
 * Edit mode on fixtures, for screenshots against Paper E1: `#explorer/<scene>`
 * renders the real shell in Edit on a stand-in store and bridge. Its own chunk.
 */
import { Capability, HostId, Sequence } from "@polaris/protocol";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand/vanilla";
import type { HostView, PolarisApi } from "../../../../../shared/api.ts";
import { App } from "../../../../app/App.tsx";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { createNavigation } from "../../../../routes/navigation.ts";
import { modelFromSnapshot } from "../../../../store/hostModel.ts";
import {
  type AppState,
  type Connection,
  initialState,
  sessionKey,
} from "../../../../store/store.ts";
import { standInBridge } from "../../../bridge.ts";
import { startDraft } from "../data/actions.ts";
import { explorerKey, patchExplorer } from "../data/store.ts";
import { setSyncRun } from "../data/sync.ts";
import { SYNC, SYNC_SCENES, type SyncScene } from "./syncFixtures.ts";
import { openFile } from "../../index.ts";
import { onSaveCopyEvent } from "../../../save-copy/index.ts";
import { openDiff, targetOf } from "../../diff/index.ts";
import { setDiffPrefs } from "../../diff/model/prefs.ts";
import {
  DIFF_ENTRIES,
  DIFF_OPEN,
  DIFF_SCENES,
  type DiffScene,
  shown,
  worktree,
} from "./diffFixtures.ts";
import {
  CHECKOUT,
  HOME,
  listing,
  PLANNING,
  planning,
  planningModel,
  RECONNECT,
  RECONNECT_HEAD,
  ROOT,
  SPIKE,
  spike,
  spikeApproval,
  spikeModel,
  spikeReplyModel,
  STATUS,
  WORKSPACE,
  workspace,
} from "./fixtures.ts";

const LOCAL = "local";

const SCENES = [
  "files",
  "changes",
  "draft",
  "no-git",
  "remote",
  "checkout",
  "agent",
  "save-copy",
  "save-toasts",
  "save-failed",
  "save-transcript",
  ...DIFF_SCENES,
  ...SYNC_SCENES,
] as const;

type Scene = (typeof SCENES)[number];

const isDiffScene = (scene: Scene): scene is DiffScene => scene.startsWith("diff");

const isSyncScene = (scene: Scene): scene is SyncScene => scene.startsWith("sync");

const reconnecting = (scene: Scene) =>
  scene === "remote" || (isSyncScene(scene) && SYNC[scene].reconnecting === true);

/** The Save a copy scenes (Paper DL1–DL4) need a remote Host, connected. */
const isSaveScene = (scene: Scene) => scene.startsWith("save");

const remote = (scene: Scene) => reconnecting(scene) || isSaveScene(scene);

const host = (scene: Scene): HostView => ({
  key: LOCAL,
  label: remote(scene) ? "Linux VM" : "Vega Studio",
  colour: null,
  alias: remote(scene) ? "linux-vm" : null,
  kind: remote(scene) ? "ssh" : "local",
  proofHarness: false,
  status: {
    state: reconnecting(scene) ? "reconnecting" : "connected",
    failure: null,
    attempt: 0,
    since: Date.now() - 12_000,
    nextAttemptAt: null,
    host: {
      hostId: HostId.make("studio"),
      hostname: "studio",
      platform: "darwin-arm64",
      daemonVersion: "0.0.0",
      homeDir: HOME,
      startedAt: "2026-09-29T00:00:00.000Z",
    },
    capabilities: Capability.literals,
    epoch: 1,
    latencyMs: reconnecting(scene) ? 84 : null,
    lastSeenAt: null,
  },
});

const stateFor = (scene: Scene): AppState => ({
  ...initialState,
  hosts: [host(scene)],
  hostModels: {
    [LOCAL]: {
      ...modelFromSnapshot({
        sequence: Sequence.make(40),
        workspaces: [workspace],
        worktrees: [],
        sessions: [
          {
            session: spike,
            pendingApprovals: [spikeApproval],
            lastTurnPreview: null,
            subagents: [],
          },
          { session: planning, pendingApprovals: [], lastTurnPreview: null, subagents: [] },
        ],
      }),
      synchronized: true,
    },
  },
  sessions: {
    [sessionKey(LOCAL, SPIKE)]: scene === "save-transcript" ? spikeReplyModel : spikeModel,
    [sessionKey(LOCAL, PLANNING)]: planningModel,
  },
});

const ok = <A,>(value: A) => Promise.resolve({ ok: true as const, value });

const refuse = (code: string) =>
  Promise.resolve({ ok: false as const, error: { code, message: "preview" } });

interface Input {
  readonly path?: string;
  readonly cwd?: string;
  readonly revision?: string;
}

const isReconnect = (path: string | undefined) =>
  path?.endsWith("daemon/src/hosts/reconnect.ts") === true;

const text = (path: string | undefined) =>
  isReconnect(path) ? RECONNECT : `// ${path?.split("/").at(-1) ?? ""}\n`;

const TRACKED = { upstream: "origin/main", gone: false, remote: null };

const statusFor = (scene: Scene, cwd: string | undefined) => {
  if (cwd === CHECKOUT) return { ...STATUS, entries: [], tracking: TRACKED };

  if (isDiffScene(scene))
    return { ...STATUS, entries: [...STATUS.entries, ...DIFF_ENTRIES], tracking: TRACKED };

  if (!isSyncScene(scene)) return { ...STATUS, tracking: TRACKED };
  const { branch, ahead, behind, tracking } = SYNC[scene];

  return { ...STATUS, branch, ahead, behind, tracking };
};

/** A small stand-in flame graph for the transcript image: [x, width, colour] per frame, by row. */
const FRAMES: ReadonlyArray<ReadonlyArray<readonly [number, number, string]>> = [
  [[0, 358, "#c8743a"]],
  [
    [0, 248, "#d9964f"],
    [260, 80, "#d9964f"],
  ],
  [
    [20, 158, "#e3b36a"],
    [270, 48, "#e3b36a"],
  ],
  [
    [40, 78, "#ecd08c"],
    [140, 28, "#ecd08c"],
  ],
];

const flame = async () => {
  const canvas = new OffscreenCanvas(360, 120);
  const context = canvas.getContext("2d");

  FRAMES.forEach((frames, row) => {
    for (const [x, width, colour] of frames) {
      if (context === null) return;
      context.fillStyle = colour;
      context.fillRect(x, 96 - row * 26, width, 22);
    }
  });

  return new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
};

const VERSION = { mtimeMs: 0, size: 0, hash: "preview" };

/** What the stand-in bridge answers: a request's Result, success or refusal. */
type Answer =
  | { readonly ok: true; readonly value: object }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

type Handler = (input: Input) => Promise<Answer>;

const handlers = (scene: Scene) =>
  ({
    "files.listDir": ({ path }) => {
      const entries = listing(path ?? "");

      return entries === undefined ? refuse("FileError") : ok(entries);
    },
    "files.stat": ({ path }) => {
      if (scene !== "no-git" && (path === `${ROOT}/.git` || path === `${CHECKOUT}/.git`))
        return ok({ name: ".git", path, kind: "directory", size: 0, modifiedAt: "" });

      return isSaveScene(scene)
        ? ok({ name: "", path: path ?? "", kind: "file", size: 4301, modifiedAt: "" })
        : refuse("FileError");
    },
    "git.status": ({ cwd }) => ok(statusFor(scene, cwd)),
    "files.read": async ({ path }) =>
      path?.endsWith(".png") === true
        ? ok({
            size: 2048,
            mimeType: "image/png",
            content: { kind: "bytes", bytes: await flame() },
          })
        : ok({ size: 0, mimeType: "text/plain", content: worktree(path ?? "") }),
    "files.readVersioned": ({ path }) =>
      ok({ version: VERSION, mimeType: "text/plain", content: { kind: "text", text: text(path) } }),
    "git.show": ({ path, revision }) =>
      ok({
        size: 0,
        mimeType: "text/plain",
        content: isDiffScene(scene)
          ? shown(revision ?? "", path ?? "")
          : { kind: "text", text: isReconnect(path) ? RECONNECT_HEAD : text(path) },
      }),
  }) satisfies Record<string, Handler>;

const bridgeFor = (scene: Scene): PolarisApi => {
  const answers = new Map<string, Handler>(Object.entries(handlers(scene)));

  return {
    // SAFETY: each handler answers with the output type of the method it is named for.
    request: ((method: string, input: Input) =>
      answers.get(method)?.(input) ?? refuse("Unsupported")) as PolarisApi["request"],
    subscribe: () => () => undefined,
    onAppEvent: () => () => undefined,
  };
};

const KEY = explorerKey(LOCAL, WORKSPACE);

/** The tabs of E1; the editor starts when its pane mounts, so this runs after the first render. */
const openTabs = (scene: Scene) => {
  for (const path of [
    "daemon/src/hosts/reconnect.ts",
    "daemon/src/hosts/transport.ts",
    "CONTEXT.md",
  ]) {
    openFile({ hostKey: LOCAL, workspaceId: WORKSPACE, path: `${ROOT}/${path}` });
  }

  // "agent": the file Polaris planning is writing now is the one open (Paper E3).
  const active =
    scene === "agent"
      ? "desktop/src/orchestrator/working-strip.tsx"
      : "daemon/src/hosts/reconnect.ts";

  openFile({ hostKey: LOCAL, workspaceId: WORKSPACE, path: `${ROOT}/${active}` });

  if (isDiffScene(scene)) openSceneDiff(scene);
};

/** The diff a scene shows, opened as a click in Changes would. */
const openSceneDiff = (scene: DiffScene) => {
  const { path, side, style, syntax } = DIFF_OPEN[scene];
  const where = { hostKey: LOCAL, workspaceId: WORKSPACE, toplevel: ROOT };
  const entry = { path, origPath: null, index: ".", worktree: "M" };
  const target = targetOf(where, entry, side, side === "staged" ? "added" : "modified");

  setDiffPrefs({ style, syntax });

  if (target !== null) openDiff(target, true);
};

const MB = 1024 * 1024;

/** Paper DL3's toasts, from the same events main sends. */
const saveToasts = (scene: Scene) => {
  const base = { name: "trace-export.parquet", hostLabel: "Linux VM", bytesTotal: 180 * MB };
  const now = Date.now();

  if (scene === "save-failed") {
    onSaveCopyEvent({ ...base, id: "f1", state: "failed", bytesDone: 0, error: "host-offline" });

    return;
  }

  onSaveCopyEvent({ ...base, id: "s1", state: "saving", bytesDone: 0 }, now - 3000);
  onSaveCopyEvent({ ...base, id: "s1", state: "saving", bytesDone: 42 * MB }, now);
  onSaveCopyEvent({
    id: "s2",
    name: "reconnect.ts",
    hostLabel: "Linux VM",
    state: "saved",
    bytesDone: 4301,
    bytesTotal: 4301,
    localPath: "~/Downloads/reconnect.ts",
  });
};

const prepare = (scene: Scene) => {
  if (scene === "save-toasts" || scene === "save-failed") setTimeout(() => saveToasts(scene), 400);

  if (isSyncScene(scene)) setSyncRun(KEY, SYNC[scene].run);

  patchExplorer(KEY, () => ({
    view: scene === "changes" || isDiffScene(scene) || isSyncScene(scene) ? "changes" : "files",
    root: scene === "checkout" ? CHECKOUT : null,
    expanded: new Set([
      `${ROOT}/daemon`,
      `${ROOT}/daemon/src`,
      `${ROOT}/daemon/src/hosts`,
      `${ROOT}/desktop`,
      `${ROOT}/desktop/src`,
    ]),
  }));

  if (scene === "draft")
    startDraft(KEY, { kind: "create", dir: `${ROOT}/daemon/src/hosts`, entry: "file" });
};

const sceneOf = (hash: string): Scene => {
  const name = hash.replace(/^#explorer\//, "");

  return SCENES.find((s) => s === name) ?? "files";
};

export const mountExplorerPreview = (root: HTMLElement, hash: string) => {
  const scene = sceneOf(hash);
  const store = createStore<AppState>(() => stateFor(scene));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: (density) => store.setState({ density }),
    setAppearance: ({ density, theme }) => store.setState({ density, theme }),
  };

  const navigation = createNavigation({ app: store, storage: null });

  standInBridge(bridgeFor(scene));
  prepare(scene);
  navigation.actions.selectWorkspace({ hostKey: LOCAL, workspaceId: WORKSPACE });

  if (scene === "save-transcript")
    navigation.actions.selectSession({ hostKey: LOCAL, sessionId: SPIKE });
  else navigation.actions.setMode("edit");

  createRoot(root).render(
    <App value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }} />
  );

  setTimeout(() => openTabs(scene), 100);

  return connection.setDensity;
};
