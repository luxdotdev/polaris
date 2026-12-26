/** The real windows and IPC over a recorded Electron, in a child Bun so the mock stays there. */
import { expect, test } from "bun:test";
import { Schema } from "effect";

const here = (path: string) => JSON.stringify(new URL(path, import.meta.url).pathname);

const ELECTRON = `
  import { mock } from "bun:test";
  import { EventEmitter } from "node:events";
  const made = [];
  class Contents extends EventEmitter {
    opens = null; policy = null; ignored = false;
    setWindowOpenHandler(handler) { this.opens = handler; }
    setWebRTCIPHandlingPolicy(policy) { this.policy = policy; }
    setIgnoreMenuShortcuts(on) { this.ignored = on; }
    isDestroyed() { return false; }
    send() {}
    focus() {}
  }
  class BrowserWindow extends EventEmitter {
    static getAllWindows = () => made;
    constructor(options) { super(); this.options = options; this.webContents = new Contents(); made.push(this); }
    isDestroyed() { return this.gone === true; }
    isFocused() { return false; }
    loadURL() { return Promise.resolve(); }
    setBackgroundColor() {}
    setMenuBarVisibility() {}
    setTitle() {}
    destroy() { this.gone = true; this.emit("closed"); }
  }
  const area = { id: 1, workArea: { x: 0, y: 0, width: 2560, height: 1440 } };
  const nativeTheme = Object.assign(new EventEmitter(), { shouldUseDarkColors: true });
  const ipc = { handle: new Map(), on: new Map() };
  mock.module("electron", () => ({
    BaseWindow: class {},
    app: { focus() {} },
    BrowserWindow, Menu: {}, nativeTheme, dialog: {}, net: {}, session: {},
    screen: { getAllDisplays: () => [area], getPrimaryDisplay: () => area },
    shell: { openExternal: async () => {} },
    WebContentsView: class {},
    protocol: { handle() {}, unhandle() {} },
    ipcMain: {
      handle: (channel, run) => ipc.handle.set(channel, run),
      on: (channel, run) => ipc.on.set(channel, run),
    },
  }));
`;

const inChild = <A>(schema: Schema.Codec<A, unknown>, scenario: string): A => {
  const child = Bun.spawnSync([process.execPath, "-e", `${ELECTRON}${scenario}`], {
    cwd: new URL(".", import.meta.url).pathname,
    stdout: "pipe",
    stderr: "pipe",
  });

  expect({ exitCode: child.exitCode, stderr: child.stderr.toString() }).toMatchObject({
    exitCode: 0,
  });

  return Schema.decodeUnknownSync(Schema.fromJsonString(schema))(
    child.stdout.toString().trim().split("\n").at(-1)
  );
};

const Limits = Schema.Struct({
  preferences: Schema.Unknown,
  policy: Schema.String,
  popup: Schema.Unknown,
  leaves: Schema.Record(Schema.String, Schema.Boolean),
  subframeLeaves: Schema.Boolean,
});

test("a popped-out Browser's window has the main window's limits, and goes to no other page of the app", () => {
  const { main, popout } = inChild(
    Schema.Struct({ main: Limits, popout: Limits }),
    `
    const { Option } = await import("effect");
    const { createMainWindow, createPopoutWindow } = await import(${here("./window.ts")});
    const { isTrustedUrl } = await import(${here("./origin.ts")});
    const input = { preload: "/preload.cjs", show: false, icon: null, savedState: Option.none(), saveState() {} };
    const goes = (win, name, url, extra) => {
      let refused = false;
      const event = { url, ...extra, preventDefault: () => { refused = true; } };
      win.webContents.emit(name, event, url);
      return !refused;
    };
    const limits = (win) => ({
      preferences: { ...win.options.webPreferences, spellcheck: null },
      policy: win.webContents.policy,
      popup: win.webContents.opens({ url: "https://example.com/" }),
      leaves: Object.fromEntries(
        ["https://example.com/", "file:///etc/passwd", "app://polaris/index.html", "app://polaris/browser.html"]
          .map((url) => [url, goes(win, "will-navigate", url)])
      ),
      subframeLeaves: goes(win, "will-frame-navigate", "https://example.com/", { isMainFrame: false }),
    });
    const main = createMainWindow({ ...input, url: "app://polaris/index.html", trusted: (url) => isTrustedUrl(url, null) });
    const { win } = createPopoutWindow({ ...input, url: "app://polaris/browser.html", title: "t", others: 0 });
    console.log(JSON.stringify({ main: limits(main), popout: limits(win) }));
    `
  );

  expect(popout.preferences).toEqual(main.preferences);
  expect(popout.preferences).toMatchObject({
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
  });
  expect(popout.policy).toBe(main.policy);
  expect(popout.policy).toBe("disable_non_proxied_udp");
  expect(popout.popup).toEqual({ action: "deny" });
  expect(popout.subframeLeaves).toBe(false);
  expect(main.leaves).toMatchObject({ "https://example.com/": false, "file:///etc/passwd": false });
  expect(popout.leaves).toEqual({
    "https://example.com/": false,
    "file:///etc/passwd": false,
    "app://polaris/index.html": false,
    "app://polaris/browser.html": true,
  });
});

test("main answers a popped-out window about its own Browser alone, and ignores it on every other channel", () => {
  const outcome = inChild(
    Schema.Struct({
      own: Schema.String,
      others: Schema.Record(Schema.String, Schema.String),
      surface: Schema.String,
      recording: Schema.Struct({ popout: Schema.Boolean, main: Schema.Boolean }),
      told: Schema.Struct({
        popout: Schema.Array(Schema.Int),
        main: Schema.Array(Schema.Int),
      }),
    }),
    `
    const { Effect, ManagedRuntime, Layer } = await import("effect");
    const { registerIpc } = await import(${here("./ipc/index.ts")});
    const { CHANNELS } = await import(${here("../shared/api.ts")});
    const { bindWindow } = await import(${here("./browser/limit.ts")});
    let surface = "none";
    let spans = 0;
    let crashes = 0;
    registerIpc({
      runtime: ManagedRuntime.make(Layer.empty),
      trusted: (url) => url.startsWith("app://polaris/"),
      selfTraces: { ingestRenderer: () => spans++, withRendererTrace: (_t, _m, run) => run },
      crashes: () => crashes++,
      context: { browser: { hide: (_h, _s, from) => { surface = from; } } },
    });
    const senderFrame = { url: "app://polaris/browser.html" };
    const popout = Object.assign(new Contents(), { id: 7 });
    const main = Object.assign(new Contents(), { id: 1 });
    bindWindow(popout, { hostKey: "mac", sessionId: "s1" });
    const ask = async (method, input) => {
      const answer = await ipc.handle.get(CHANNELS.request)({ sender: popout, senderFrame }, { method, input });
      return answer.ok ? "ok" : answer.error.code;
    };
    const mine = { hostKey: "mac", sessionId: "s1" };
    const others = {
      "another session": await ask("browser.hide", { hostKey: "mac", sessionId: "s2" }),
      popOut: await ask("browser.popOut", { ...mine, workspaceId: "w", about: {} }),
      files: await ask("files.read", { ...mine, path: "/etc/passwd", offset: 0, length: 1 }),
      settings: await ask("settings.get", mine),
      unknown: await ask("constructor", mine),
    };
    const own = await ask("browser.hide", mine);
    const record = ipc.handle.get(CHANNELS.keybindingRecording);
    const recording = {
      popout: await record({ sender: popout, senderFrame }, true),
      main: await record({ sender: main, senderFrame }, true),
    };
    const tell = (sender) => {
      ipc.on.get(CHANNELS.selfSpans)({ sender, senderFrame }, []);
      ipc.on.get(CHANNELS.crash)({ sender, senderFrame }, { kind: "error", externalFrames: 0 });
      return [spans, crashes];
    };
    const told = { popout: tell(popout), main: tell(main) };
    console.log(JSON.stringify({ own, others, surface, recording, told }));
    process.exit(0);
    `
  );

  expect(outcome).toEqual({
    own: "ok",
    others: {
      "another session": "Forbidden",
      popOut: "Forbidden",
      files: "Forbidden",
      settings: "Forbidden",
      unknown: "Forbidden",
    },
    // Its page area is laid over its own window, never over Output.
    surface: "window",
    recording: { popout: false, main: true },
    // Spans and crashes counted after each sender's try.
    told: { popout: [0, 0], main: [1, 1] },
  });
});

test("a popped-out window hears no app events, and doesn't stand in for the main window", () => {
  const outcome = inChild(
    Schema.Struct({ heard: Schema.Array(Schema.String), window: Schema.String }),
    `
    const { Option } = await import("effect");
    const { createMainWindow, createPopoutWindow } = await import(${here("./window.ts")});
    const { appWindow, broadcast } = await import(${here("./appWindows.ts")});
    const input = { url: "app://polaris/browser.html", preload: "/p", show: false, icon: null, savedState: Option.none(), saveState() {} };
    const heard = [];
    const { win } = createPopoutWindow({ ...input, title: "popout", others: 0 });
    const main = createMainWindow({ ...input, trusted: () => true });
    win.webContents.send = () => heard.push("popout");
    main.webContents.send = () => heard.push("main");
    win.isFocused = () => true;
    broadcast({ kind: "editor-save-all" });
    console.log(JSON.stringify({ heard, window: appWindow() === main ? "main" : "other" }));
    `
  );

  expect(outcome).toEqual({ heard: ["main"], window: "main" });
});
