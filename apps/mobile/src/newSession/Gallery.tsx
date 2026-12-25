/**
 * A development screen of a new session's states from fixtures, for screenshots: launch a
 * development build with `-polarisDevNewSession <ao|aq|ar|as|away|signin|pending|failed>` (and `-polarisDevTheme`,
 * `-polarisDevData worst` for break-ui's hosts, or `muse-install` / `muse-update` / `muse-unsupported` for Muse setup).
 */
import {
  HarnessAvailability,
  HarnessModels,
  type HarnessStatus,
  HostHarnesses,
  Model,
  ModelId,
  SessionId,
  Timestamp,
  TurnId,
  Workspace,
  WorkspaceId,
} from "@polaris/protocol";
import { Schema } from "effect";
import { useEffect, useState } from "react";
import { Platform, Settings } from "react-native";
import { GalleryHosts } from "../runtime/hosts.tsx";
import { ThemeName, useTheme } from "../theme";
import { type GalleryHost, galleryHost } from "../thread/galleryHost.testing.ts";
import { ThreadScreen } from "../thread/ThreadScreen.tsx";
import { DATASETS, GALLERY_MODELS } from "../thread/worstCase.testing.ts";
import type { NewSessionApi } from "./api.ts";
import type { DraftStore } from "./draftWriter.ts";
import type { ForkableSession, ForkTurn } from "./forkSource.ts";
import type { SheetHost } from "./model.ts";
import { NewSessionScreen } from "./NewSessionScreen.tsx";
import { WorkspaceSheet } from "./WorkspaceSheet.tsx";

const GalleryState = Schema.Literals([
  "ao",
  "aq",
  "ar",
  "as",
  "away",
  "signin",
  "pending",
  "failed",
]);

type GalleryState = typeof GalleryState.Type;

const launchArgument = <A,>(key: string, is: (value: unknown) => value is A): A | null => {
  const value: unknown = Platform.OS === "ios" ? Settings.get(key) : undefined;

  return is(value) ? value : null;
};

const STATE = __DEV__ ? launchArgument("polarisDevNewSession", Schema.is(GalleryState)) : null;

export const newSessionGalleryOn = (): boolean => STATE !== null;

const workspace = (id: string, path: string, isGitRepo = true, missing = false) =>
  Workspace.make({
    id: WorkspaceId.make(id),
    path,
    name: path.split("/").at(-1) ?? id,
    isGitRepo,
    worktreeRoot: `${path}.worktrees`,
    hidden: false,
    missing,
    registeredAt: Timestamp.make("2026-10-01T00:00:00Z"),
  });

const used = (workspaceId: string, hoursAgo: number) => ({
  workspaceId,
  harness: "claude",
  model: "claude-opus-5-5",
  updatedAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
});

const forkable = (
  id: string,
  title: string,
  harness: string,
  hoursAgo: number
): ForkableSession => ({
  ...used("polaris", hoursAgo),
  id: SessionId.make(id),
  title,
  harness,
  state: "idle",
  turnCount: 3,
});

const TURNS: ReadonlyArray<ForkTurn> = [
  "Cover the reconnect with a test",
  "Back off between attempts, and say so in the log",
  "Fix the relay's reconnect loop",
].map((prompt, i) => ({
  turnId: TurnId.make(`turn-${3 - i}`),
  number: 3 - i,
  prompt,
  checkpointed: true,
}));

const STUDIO: SheetHost = {
  hostId: "studio",
  hostName: "vega-studio",
  connected: true,
  state: "connected",
  latencyMs: 4,
  route: "network",
  homeDir: "/Users/lucas",
  workspaces: [
    workspace("polaris", "/Users/lucas/code/polaris"),
    workspace("nj-homes", "/Users/lucas/code/nj-homes"),
    workspace("sightline", "/Users/lucas/work/sightline"),
  ],
  sessions: [used("polaris", 1), used("nj-homes", 3), used("sightline", 9)],
  forkable: [
    forkable("relay", "Fix the relay reconnect backoff", "claude", 1),
    forkable("icons", "Redraw the widget icons at 2x", "codex", 6),
    forkable("notes", "", "claude", 30),
  ],
  capabilities: ["session.plan-mode", "session.fork", "linked-devices.fork"],
};

const RPI: SheetHost = {
  hostId: "rpi",
  hostName: "attic-rpi",
  connected: true,
  state: "connected",
  latencyMs: 31,
  route: "relay",
  homeDir: "/home/lucas",
  workspaces: [
    workspace("dcai", "/home/lucas/dcai"),
    workspace("home-assistant-config", "/home/lucas/home-assistant-config", false),
  ],
  sessions: [used("dcai", 5)],
  forkable: null,
  capabilities: [],
};

const LONG_PATH =
  "/Users/aleksandra.wisniewska-kowalczyk/Developer/northwind-industries-holdings/platform-monorepo-customer-facing-dashboard-v2";

const extra = (hostId: string, hostName: string, workspaces: ReadonlyArray<string>): SheetHost => ({
  ...RPI,
  hostId,
  hostName,
  route: "network",
  latencyMs: 12,
  workspaces: workspaces.map((path, i) => workspace(`${hostId}-${i}`, path)),
  sessions: [],
});

/** break-ui: a long host name, long workspace names and paths, six hosts, one with none. */
const WORST: ReadonlyArray<SheetHost> = [
  {
    ...STUDIO,
    hostName: "aleksandra-wisniewska-kowalczyk-macbook-pro-16-northwind",
    homeDir: "/Users/aleksandra.wisniewska-kowalczyk",
    workspaces: [
      workspace("polaris", LONG_PATH),
      ...Array.from({ length: 14 }, (_, i) =>
        workspace(
          `ws-${i}`,
          `/Users/aleksandra.wisniewska-kowalczyk/code/service-${i}-${"x".repeat(i)}`,
          true,
          i === 0
        )
      ),
    ],
    sessions: [used("polaris", 1)],
  },
  { ...RPI, hostName: "Jo", workspaces: [] },
  extra("build", "build-farm-ubuntu-24-04-arm64-07", [
    "/srv/ci/northwind-industries-holdings-release-pipeline",
  ]),
  extra("tokyo", "東京-render-farm-01", ["/home/レンダー/プロジェクト-アニメーション"]),
  extra("gpu", "gpu-box", ["/opt/ml/train"]),
  extra("ci", "ci-runner-ephemeral-3f9c2a1b", ["/tmp/ci"]),
];

const DEV_DATA = __DEV__
  ? launchArgument(
      "polarisDevData",
      Schema.is(Schema.Literals(["worst", "muse-install", "muse-update", "muse-unsupported"]))
    )
  : null;

const MUSE_HOST: SheetHost = {
  ...RPI,
  hostName: "Cedar VM",
  homeDir: "/home/demo",
  workspaces: [workspace("sample", "/home/demo/sample")],
  sessions: [],
};

const UNSUPPORTED = HostHarnesses.make({
  harnesses: [
    HarnessAvailability.make({
      harness: "muse",
      status: "unsupported",
      version: null,
      minVersion: "1.4.28",
      olderThanTested: null,
      signInKind: null,
      detail: "Muse Code isn't supported on Windows hosts.",
      signInArgv: null,
    }),
  ],
  checkedAt: "2026-10-29T09:00:00Z",
});

const museSetup = (state: GalleryState): HostHarnesses | null => {
  if (state === "ar" && DEV_DATA === "muse-unsupported") return UNSUPPORTED;

  if (state !== "ar" || (DEV_DATA !== "muse-install" && DEV_DATA !== "muse-update")) return null;

  const outdated = DEV_DATA === "muse-update";

  return HostHarnesses.make({
    harnesses: [
      availability(
        "muse",
        outdated ? "outdated" : "not-installed",
        outdated ? "1.4.27" : null,
        "1.4.28"
      ),
    ],
    checkedAt: "2026-10-29T09:00:00Z",
  });
};

/** In AR, the long-named host was the last used and has nothing ready (the Pi's harnesses). */
const SWAPPED = new Map([
  ["studio", "rpi"],
  ["rpi", "studio"],
]);

const worstHosts = (state: GalleryState): ReadonlyArray<SheetHost> =>
  state === "ar"
    ? WORST.map((host) => ({
        ...host,
        hostId: SWAPPED.get(host.hostId) ?? host.hostId,
        sessions: host.hostId === "studio" ? [used("polaris", 0.5)] : host.sessions,
      }))
    : WORST;

const HOSTS: Readonly<Record<GalleryState, ReadonlyArray<SheetHost>>> = {
  ao: [STUDIO, RPI],
  aq: [STUDIO, { ...RPI, connected: false, state: "reconnecting", latencyMs: null }],
  // The Pi was the last used: it opens there, with nothing ready on it.
  ar: [{ ...STUDIO, sessions: [used("polaris", 9)] }, RPI],
  as: [],
  // Opens on vega-studio, which drops to Reconnecting once its cards are up.
  away: [STUDIO, RPI],
  // Opens on OpenCode, which needs sign-in, with the keyboard up.
  signin: [STUDIO, RPI],
  // Claude Code's last-used Model is never listed: its card and chip say it's being checked.
  pending: [STUDIO, RPI],
  // vega-studio's harness check times out: the reason, with Check again.
  failed: [STUDIO, RPI],
};

const availability = (
  harness: string,
  status: HarnessStatus,
  version: string | null,
  minVersion = "2.1.0"
) =>
  HarnessAvailability.make({
    harness,
    status,
    version,
    minVersion,
    olderThanTested: null,
    signInKind: null,
    detail: null,
    signInArgv: null,
  });

const READY = HostHarnesses.make({
  harnesses: [
    availability("claude", "ready", "2.1.4"),
    availability("codex", "ready", "0.9.0"),
    availability("opencode", "needs-sign-in", "1.2.0"),
  ],
  checkedAt: "2026-10-29T09:00:00Z",
});

const NONE = HostHarnesses.make({
  harnesses: [
    availability("claude", "outdated", "2.0.9"),
    availability("codex", "not-installed", null),
  ],
  checkedAt: "2026-10-29T09:00:00Z",
});

const api = (state: GalleryState): NewSessionApi => ({
  availability: (hostId) =>
    state === "failed"
      ? Promise.reject(new Error("timed out"))
      : Promise.resolve(state === "ar" && hostId === "rpi" ? (museSetup(state) ?? NONE) : READY),
  models: (_, harness) =>
    state === "pending" && harness === "claude"
      ? new Promise(() => undefined)
      : Promise.resolve(
          HarnessModels.make({
            harness,
            models: harness === "codex" ? CODEX_MODELS : GALLERY_MODELS,
            switchesModel: true,
            backgroundsCommands: false,
            runsShellCommands: true,
            fetchedAt: "2026-10-29T09:00:00Z",
          })
        ),
  dispatch: () => Promise.reject(new Error("the gallery starts nothing")),
  followTurns: (_, __, set) => {
    set({ kind: "ready", value: TURNS });

    return () => undefined;
  },
  saveDraft: () => Promise.resolve(),
});

const CODEX_MODELS = [
  Model.make({
    id: ModelId.make("gpt-6.3"),
    name: "GPT-6.3",
    description: null,
    efforts: [],
    defaultEffort: null,
    isDefault: true,
  }),
];

const NO_DRAFTS: DraftStore = { load: () => Promise.resolve(null), save: () => Promise.resolve() };

/** MX-AS: the real thread over the gallery's fake Host, rising. */
const Started = () => {
  const [host, setHost] = useState<GalleryHost | null>(null);

  useEffect(() => {
    let opened: GalleryHost | null = null;

    void galleryHost("gallery-started", "vega-studio", DATASETS.started()).then((made) => {
      opened = made;
      setHost(made);
    });

    return () => opened?.close();
  }, []);

  return host === null ? null : (
    <GalleryHosts hosts={[host.connection]}>
      <ThreadScreen
        hostId={host.connection.hostId}
        sessionId={SessionId.make("s1")}
        onBack={() => undefined}
        rise
      />
    </GalleryHosts>
  );
};

export const NewSessionGallery = () => {
  const { setTheme } = useTheme();
  const state: GalleryState = STATE ?? "ao";

  const [hosts, setHosts] = useState(() => {
    if (museSetup(state) !== null) return [MUSE_HOST];

    return DEV_DATA === "worst" && state !== "as" ? worstHosts(state) : HOSTS[state];
  });

  useEffect(() => {
    if (state !== "away") return;

    const timer = setTimeout(
      () =>
        setHosts((was) =>
          was.map((h) =>
            h.hostId === "studio"
              ? { ...h, connected: false, state: "reconnecting", latencyMs: null }
              : h
          )
        ),
      2500
    );

    return () => clearTimeout(timer);
  }, [state]);

  const [fake] = useState(() => api(state));
  const [placing, setPlacing] = useState(false);

  // Opened after the field takes focus, as a tap on the place line would.
  useEffect(() => {
    if (state !== "aq") return;
    const timer = setTimeout(() => setPlacing(true), 1500);

    return () => clearTimeout(timer);
  }, [state]);

  useEffect(() => {
    const theme = launchArgument("polarisDevTheme", Schema.is(ThemeName));

    if (theme !== null) setTheme(theme);
    // Launch arguments are read once.
  }, []);

  if (state === "as") return <Started />;

  return (
    <>
      <NewSessionScreen
        hosts={hosts}
        api={fake}
        connectionFor={() => null}
        onStarted={() => undefined}
        onBack={() => undefined}
        draftStore={NO_DRAFTS}
        {...(state === "signin" ? { harness: "opencode", autoFocus: true } : {})}
      />
      <WorkspaceSheet
        open={placing}
        onClose={() => undefined}
        hosts={hosts}
        target={{ hostId: "studio", workspaceId: "polaris" }}
        onPick={() => undefined}
        worktree={{
          on: true,
          caption: "On: works on polaris/fix-the-relay-reconnect-backoff-7f3a",
          enabled: true,
          onChange: () => undefined,
        }}
      />
    </>
  );
};
