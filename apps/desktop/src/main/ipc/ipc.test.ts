import { SaveCopies } from "../saveCopy/index.ts";
/**
 * The IPC contract against a stand-in HostDirectory: methods and feeds are
 * wired, untrusted input is decoded before anything runs, and failures cross
 * as `IpcError`s. The real path, end to end, is `scripts/smoke.ts`.
 */
import { DesktopSharing } from "../sharing/index.ts";
import { memorySharedStore } from "../sharing/store.ts";
import { DesktopAccounts } from "../accounts/index.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Exit, Layer, ManagedRuntime, SubscriptionRef } from "effect";
import type { BatchEntry, HostView } from "../../shared/api.ts";
import { DEFAULT_SESSION_PREFS } from "../../shared/sessionPrefs.ts";
import { CommandId, CommandRejected } from "@polaris/protocol";
import { HostTarget } from "@polaris/client";
import {
  type ClientServices,
  HostDirectory,
  type HostEntry,
  toIpcError,
  UnknownHost,
} from "../hosts.ts";
import { HostAccess } from "@polaris/client/access";
import { LocalHost } from "../local/index.ts";
import { createGitHubFake } from "../../../scripts/lib/githubFake/index.ts";
import { SecureStorage } from "../secure/index.ts";
import { GitHub } from "../github/index.ts";
import { Machines } from "../machines/service.ts";
import { type RequestContext, requestHandlers, requestRunner } from "./requests.ts";
import { windowSubscriptions } from "./subscriptions.ts";
import type { AppUpdateView } from "../../shared/appUpdates.ts";
import { PredictionOutcomes } from "../prediction/outcomes.ts";
import { PredictionSettings } from "../prediction/preferences.ts";
import type { Settings } from "../settings.ts";

const updateView: AppUpdateView = {
  phase: "idle",
  version: "0.1.0",
  availableVersion: null,
  readyVersion: null,
  download: null,
  failure: null,
  automatic: true,
  channel: "stable",
  lastCheckedAt: null,
  installId: "00000000-0000-4000-8000-000000000000",
  osVersion: "26.0",
  arch: "arm64",
  supported: false,
};

const view: HostView = {
  key: "local",
  label: "This Mac",
  colour: null,
  alias: null,
  kind: "local",
  proofHarness: false,
  status: {
    state: "reconnecting",
    failure: null,
    attempt: 1,
    since: 0,
    nextAttemptAt: null,
    host: null,
    capabilities: [],
    epoch: 0,
    latencyMs: null,
    lastSeenAt: null,
  },
};

const entryFor = (key: string, target: HostTarget): HostEntry => ({
  key,
  label: key,
  colour: null,
  alias: null,
  proofHarness: false,
  target,
  remoteCommand: null,
  simulatedLatencyMs: null,
});

const ENTRIES = new Map<string, HostEntry>([
  ["local", entryFor("local", HostTarget.Local({ socketPath: "/tmp/local.sock" }))],
  ["studio", entryFor("studio", HostTarget.Ssh({ alias: "studio" }))],
  ["Ubuntu", entryFor("Ubuntu", HostTarget.Wsl({ distro: "Ubuntu" }))],
]);

const directory = Layer.effect(
  HostDirectory,
  Effect.map(SubscriptionRef.make<ReadonlyArray<HostView>>([view]), (views) =>
    HostDirectory.of({
      views,
      entry: (key) => ENTRIES.get(key),
      connection: (key) => Effect.fail(new UnknownHost(key)),
      add: () => Effect.void,
      remove: () => Effect.void,
    })
  )
);

const clientServices = Layer.provideMerge(
  Machines.layer({
    settings: { get: () => ({ hosts: [{ alias: "studio" }] }), update: () => undefined },
    approvals: { approved: () => new Set(), approve: () => undefined, forget: () => undefined },
    builds: { source: "none", forPlatform: () => Effect.succeed([]) },
    aliases: () => [{ alias: "studio", hostName: null, user: null }],
    openTerminal: () => Promise.resolve(),
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        HostAccess.test(() => Effect.die("no ssh in tests")),
        LocalHost.test()
      )
    )
  ),
  directory
);

const userData = mkdtempSync(join(tmpdir(), "polaris-ipc-"));

afterAll(() => rmSync(userData, { recursive: true, force: true }));

const github = GitHub.layer({
  dir: join(userData, "github"),
  fetch: createGitHubFake().fetch,
  endpoints: { web: "https://github.test", api: "https://api.github.test" },
}).pipe(Layer.provide(SecureStorage.memory));

const accounts = DesktopAccounts.layer({
  dir: join(userData, "accounts"),
  fetch: () => Promise.reject(new TypeError("no Account Server in tests")),
  openExternal: () => Promise.resolve(),
}).pipe(Layer.provide(SecureStorage.memory));

const sharing = DesktopSharing.layer({
  dir: join(userData, "sharing"),
  fetch: () => Promise.reject(new TypeError("no avatars in tests")),
  deviceKeys: Effect.die("no relay device in tests"),
  store: memorySharedStore(),
});

const services = Layer.provideMerge(
  sharing,
  Layer.mergeAll(clientServices, github, accounts, SaveCopies.layer)
);

const revealed: Array<string> = [];

const context: RequestContext = {
  updates: {
    get: () => updateView,
    check: () => updateView,
    setAutomatic: (automatic) => ({ ...updateView, automatic }),
    setChannel: (channel) => ({ ...updateView, channel }),
  },
  restartToUpdate: () => undefined,
  showAppInFinder: () => undefined,
  settings: () => ({ theme: "dark", hosts: [{ alias: "studio" }] }),
  cache: { get: () => [], put: () => undefined, rendererFlushed: () => undefined },
  prices: { table: () => Promise.reject(new Error("no prices in tests")) },
  setAppearance: () => undefined,
  setSessions: () => undefined,
  openExternal: () => Promise.resolve(),
  serveFrame: () => "app://polaris/frame/test",
  revealInFinder: (path) => void revealed.push(path),
  proofWorkspace: () => null,
  sshHosts: () => ["studio", "pi"],
  saveSettings: () => undefined,
  appVersion: "0.1.0",
  developmentBuild: false,
  pickFolder: () => Promise.resolve(null),
  pickApp: () => Promise.resolve(null),
  writeClipboard: () => Promise.resolve(),
  writeSecretClipboard: async () => undefined,
  editAction: () => undefined,
  needsYou: () => undefined,
  showAppMenu: () => {},
};

const handlers = requestHandlers(context);

test("Prediction IPC queries and clears the same log and returns derived saved preferences", async () => {
  const dir = mkdtempSync(join(tmpdir(), "polaris-prediction-ipc-"));
  const outcomes = new PredictionOutcomes(join(dir, "outcomes.jsonl"));
  let settings: Settings = {};

  const preferences = new PredictionSettings(
    () => settings,
    (next) => {
      settings = next;
    }
  );

  const predictionHandlers = requestHandlers({
    ...context,
    predictionOutcomes: outcomes,
    predictionSettings: preferences,
  });

  try {
    outcomes.keystrokes({ keystrokes: 12 });
    const metrics = await run(requestRunner(predictionHandlers, "prediction.metrics")({}));
    expect(Exit.isSuccess(metrics) && metrics.value).toMatchObject({ shown: 0, keystrokes: 12 });

    const saved = await run(
      requestRunner(
        predictionHandlers,
        "prediction.settings.set"
      )({
        hostKey: "local",
        preferences: { ...preferences.get("local"), aggressiveness: "conservative" },
      })
    );

    expect(Exit.isSuccess(saved) && saved.value).toMatchObject({
      aggressiveness: "conservative",
      restraints: {
        pauseMs: 300,
        jumpsOffered: false,
        jumpProbe: "off",
        largeDeletionsOffered: false,
      },
    });

    const loaded = await run(
      requestRunner(predictionHandlers, "prediction.settings.get")({ hostKey: "local" })
    );

    expect(Exit.isSuccess(loaded) && loaded.value).toEqual(Exit.isSuccess(saved) && saved.value);
    const cleared = await run(requestRunner(predictionHandlers, "prediction.outcomes.clear")({}));
    expect(Exit.isSuccess(cleared) && cleared.value).toBeNull();
    const empty = await run(requestRunner(predictionHandlers, "prediction.metrics")({}));
    expect(Exit.isSuccess(empty) && empty.value).toMatchObject({ shown: 0, keystrokes: 0 });
  } finally {
    await outcomes.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

const run = async <A, E>(effect: Effect.Effect<A, E, ClientServices>) => {
  const runtime = ManagedRuntime.make(services);

  try {
    return await runtime.runPromiseExit(effect);
  } finally {
    await runtime.dispose();
  }
};

describe("requests", () => {
  test("save panel receives only a leaf and cancellation returns no transfer ID", async () => {
    const names: string[] = [];

    const panel = requestHandlers({
      ...context,
      diagnostics: {
        logsDir: "",
        redaction: { home: "", secrets: [] },
        choosePath: async (name) => {
          names.push(name);

          return null;
        },
        reveal: () => undefined,
        now: () => new Date(),
      },
    });

    const result = await run(
      requestRunner(
        panel,
        "files.saveCopy"
      )({
        hostId: "studio",
        path: "/remote/source",
        kind: "file",
        suggestedName: "../../.ssh/authorized_keys",
      })
    );

    expect(names).toEqual(["authorized_keys"]);
    expect(result).toEqual(Exit.succeed(null));
  });

  test("settings come back with their defaults filled in", async () => {
    const exit = await run(requestRunner(handlers, "settings.get")({}));

    expect(exit).toEqual(
      Exit.succeed({
        theme: "dark",
        darkTheme: "moonlit",
        density: "calm",
        textSize: "default",
        diffPalette: "default",
        motion: "system",
        codeFont: "sf-mono",
        codeFontSize: 13,
        wordWrap: false,
        keybindings: {},
        views: {
          preset: "full-stack",
          visible: ["orchestrate", "review", "edit", "data", "traces", "requests"],
        },
        productTelemetry: {
          usageMetrics: true,
          crashReports: true,
          cpuProfiles: false,
          explicit: false,
          noticeDismissedAt: null,
        },
        sessionDefaults: {},
        sessions: DEFAULT_SESSION_PREFS,
        version: "0.1.0",
        developmentBuild: false,
        commandCompletion: true,
        welcomeSeen: false,
        hosts: [{ alias: "studio", label: "studio", colour: null, forwardAgent: false }],
      })
    );
  });

  test.each([
    "http://localhost:3001/review?project=demo&view=review",
    "https://opencode.ai/docs",
    "http://example.com/docs",
    "http://localhost:3000/",
    "http://127.0.0.1:5173/",
    "http://[::1]:3000/",
  ])("opens a web URL through the browser IPC: %s", async (url) => {
    const opened: Array<string> = [];

    const open = requestRunner(
      requestHandlers({
        ...context,
        openExternal: async (target) => {
          opened.push(target);
        },
      }),
      "shell.openExternal"
    );

    expect(Exit.isSuccess(await run(open({ url })))).toBe(true);
    expect(opened).toEqual([url]);
  });

  test.each([
    "file:///C:/notes.html",
    "javascript:alert(1)",
    "data:text/html,test",
    "polaris://session/a/b",
    "about:blank",
    "https://user:secret@example.com/",
    "http://",
    "localhost:3000",
  ])("refuses an unsafe URL before calling the browser: %s", async (url) => {
    const opened: Array<string> = [];

    const open = requestRunner(
      requestHandlers({
        ...context,
        openExternal: async (target) => {
          opened.push(target);
        },
      }),
      "shell.openExternal"
    );

    expect(Exit.isFailure(await run(open({ url })))).toBe(true);
    expect(opened).toEqual([]);
  });

  test.each(["file:///etc/passwd", "polaris://session/a/b", "javascript:alert(1)"])(
    "the handler itself refuses %s, past the IPC decode",
    async (url) => {
      const opened: Array<string> = [];

      const handler = requestHandlers({
        ...context,
        openExternal: async (target) => {
          opened.push(target);
        },
      })["shell.openExternal"];

      const exit = await run(handler({ url }));

      expect(Exit.isFailure(exit)).toBe(true);
      expect(opened).toEqual([]);
    }
  );

  test("Reveal in Finder works for this Mac's Host and a WSL distro's, never over ssh", async () => {
    const reveal = requestRunner(handlers, "shell.revealInFinder");

    expect(Exit.isSuccess(await run(reveal({ hostKey: "local", path: "/tmp/a.ts" })))).toBe(true);
    expect(Exit.isFailure(await run(reveal({ hostKey: "studio", path: "/tmp/a.ts" })))).toBe(true);
    expect(Exit.isSuccess(await run(reveal({ hostKey: "Ubuntu", path: "/home/a.ts" })))).toBe(true);
    expect(revealed).toEqual(["/tmp/a.ts", "\\\\wsl.localhost\\Ubuntu\\home\\a.ts"]);
  });

  test("a refusal crosses with the Daemon's reason as its message", () => {
    const refused = new CommandRejected({
      commandId: CommandId.make("c1"),
      reason: "interrupt the Turn in flight before archiving",
    });

    expect(toIpcError(refused)).toEqual({
      code: "CommandRejected",
      message: "interrupt the Turn in flight before archiving",
    });
  });

  test.each([
    ["extensions.pair", { hostKey: "local", name: "Raycast", grant: ["read", "write"] }],
    ["extensions.pair", { hostKey: "local", name: 42, grant: ["read"] }],
    ["extensions.revoke", { hostKey: "local", id: 42 }],
    ["extensions.list", { hostKey: 42 }],
    ["dispatch", { hostKey: "local", command: {} }],
  ] as const)("invalid %s input is rejected before reaching the Host", async (method, input) => {
    const exit = await run(requestRunner(handlers, method)(input));
    expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("InvalidInput");
  });

  test("an ssh alias that reads as an option never reaches ssh", async () => {
    const exit = await run(
      requestRunner(
        handlers,
        "machines.add"
      )({
        alias: "-oProxyCommand=evil",
        label: "x",
        colour: null,
        forwardAgent: false,
      })
    );

    expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("InvalidInput");
  });

  test("a Host that doesn't exist fails as an IpcError", async () => {
    const exit = await run(
      requestRunner(handlers, "files.stat")({ hostKey: "nowhere", path: "/" })
    );

    expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("UnknownHost");
  });
});

describe("github requests", () => {
  test("a pull request with no account signed in fails with no account", async () => {
    const exit = await run(
      requestRunner(
        handlers,
        "github.pull.detail"
      )({
        pull: { repo: { owner: "acme", name: "widgets" }, number: 42 },
      })
    );

    expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("GitHubNoAccount");
  });

  test("a repository name with a path in it is refused at the boundary", async () => {
    const exit = await run(
      requestRunner(handlers, "github.recheck")({ repo: { owner: "acme", name: "../../user" } })
    );

    expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("InvalidInput");
  });
});

describe("subscriptions", () => {
  const open = () => {
    const runtime = ManagedRuntime.make(services);
    const sent: Array<BatchEntry> = [];
    let arrived = Promise.withResolvers<void>();

    const subs = windowSubscriptions({
      runtime,
      target: {
        isDestroyed: () => false,
        send: (_channel, entries) => {
          sent.push(...entries);
          arrived.resolve();
          arrived = Promise.withResolvers<void>();
        },
      },
    });

    return {
      sent,
      subs,
      /** Waits until every subscription in `ids` has been sent something. */
      heard: async (...ids: ReadonlyArray<number>) => {
        while (!ids.every((id) => sent.some((e) => e.id === id))) await arrived.promise;
      },
      close: () => {
        subs.dispose();

        return runtime.dispose();
      },
    };
  };

  test("the Host list arrives in a batch", async () => {
    const { sent, subs, heard, close } = open();

    subs.subscribe({ id: 1, kind: "hosts", input: {} });
    await heard(1);
    await close();

    expect(sent[0]).toEqual({ id: 1, items: [[view]] });
  });

  test("the machines list arrives: this Mac, then the remote Hosts from settings", async () => {
    const { sent, subs, heard, close } = open();

    subs.subscribe({ id: 1, kind: "machines", input: {} });
    await heard(1);
    await close();

    // SAFETY: the machines feed's items are MachineView lists.
    const machines = sent[0]?.items[0] as ReadonlyArray<{ key: string; status: unknown }>;
    expect(machines.map((m) => m.key)).toEqual(["local", "studio"]);
    expect(machines[1]?.status).toBeNull();
  });

  test("an unknown kind or undecodable input ends the subscription with an error", async () => {
    const { sent, subs, heard, close } = open();

    subs.subscribe({ id: 1, kind: "nope", input: {} });
    subs.subscribe({ id: 2, kind: "session", input: { hostKey: "local" } });
    await heard(1, 2);
    await close();

    expect(sent.find((e) => e.id === 1)?.end?.code).toBe("UnknownSubscription");
    expect(sent.find((e) => e.id === 2)?.end?.code).toBe("InvalidInput");
  });
});
