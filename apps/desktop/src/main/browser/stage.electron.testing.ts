/**
 * The app side of `stage.slow.test.ts` (ENG-1851): the real tab views and CDP facade in Electron,
 * one agent's screenshot per case. Prints `RESULT {...}` with what the agent got for each.
 */
import { execFileSync } from "node:child_process";
import { type CdpJson, type CdpMessage, SessionId, WorkspaceId } from "@polaris/protocol";
import { Schema } from "effect";
import { app, BrowserWindow } from "electron";
import { BrowserTab, BrowserTabId, BrowserTabOpener } from "../../shared/browserContract.ts";
import { cdpFacade } from "../browserCdp/facade.ts";
import type { CdpTabs } from "../browserCdp/ports.ts";
import { electronViews } from "./views.ts";

const sessionId = SessionId.make("mine");

const url = process.env.POLARIS_STAGE_URL ?? "about:blank";

const area = { x: 20, y: 20, width: 500, height: 400 };

const Attached = Schema.Struct({ sessionId: Schema.String });

const Shot = Schema.Struct({ data: Schema.String });

/** Polls with no cap: the test's timeout is the limit. */
const until = async (done: () => boolean) => {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 25));
};

/** Whether macOS lists a capture of this process as keeping the display awake. */
const displayHeld = () =>
  process.platform === "darwin" &&
  execFileSync("pmset", ["-g", "assertions"], { encoding: "utf8" })
    .split("\n")
    .some((line) => line.includes(`pid ${process.pid}(`) && line.includes("Capturing"));

const tabAt = (tabId: BrowserTabId) =>
  new BrowserTab({
    tabId,
    sessionId,
    url,
    title: null,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    hostAddress: false,
    agentDriving: false,
    openedBy: BrowserTabOpener.cases.User.make({}),
  });

/** A tab in its own window, and an agent attached to it. */
const world = async (name: string) => {
  const win = new BrowserWindow({ show: false, width: 700, height: 500 });

  win.showInactive();
  const loaded = Promise.withResolvers<void>();

  const views = electronViews({
    window: () => win,
    configureSession: () => Promise.resolve(),
    onChange: (_tab, change) => {
      if (change.loading === false) loaded.resolve();
    },
    onPopup: () => undefined,
    onKey: () => false,
  });

  const tab = tabAt(BrowserTabId.make(name));

  views.host.create(tab, { hostKey: "local", workspaceId: WorkspaceId.make(name) }, null);
  await loaded.promise;

  const tabs: CdpTabs = {
    sessionTabs: () => [tab],
    hasTabs: () => true,
    debuggeeOf: (tabId) => views.contentsOf(tabId)?.debugger ?? null,
    keepDrawing: views.keepDrawing,
    openTab: () => Promise.reject(new Error("no more tabs")),
    closeTab: () => Promise.resolve(),
    activateTab: () => Promise.resolve(),
    allowsUrl: () => true,
    setAgentDriving: () => undefined,
    subscribe: () => () => undefined,
  };

  const waiting = new Map<CdpMessage["id"], (message: CdpMessage) => void>();
  let session = "";
  let next = 1;

  const facade = cdpFacade({
    hostKey: "local",
    sessionId,
    tabs,
    versions: { chrome: "", v8: "", userAgent: "" },
    captureTimeoutMs: 3000,
    send: (message) => {
      if (message.method === "Target.attachedToTarget")
        session = Schema.decodeUnknownSync(Attached)(message.params).sessionId;
      waiting.get(message.id)?.(message);
    },
  });

  const call = (method: string, params: CdpJson = {}) =>
    new Promise<CdpMessage>((resolve) => {
      const id = next++;

      waiting.set(id, resolve);
      facade.receive(
        session === "" ? { id, method, params } : { id, method, params, sessionId: session }
      );
    });

  await call("Target.attachToTarget", { targetId: tab.tabId, flatten: true });

  /** What the agent gets: `png`, or the error it reads. */
  const shoot = async () => {
    const reply = await call("Page.captureScreenshot", { format: "png" });

    if (reply.error !== undefined) return reply.error.message;
    const png = Buffer.from(Schema.decodeUnknownSync(Shot)(reply.result).data, "base64");

    return png.readUInt32BE(16) > 0 ? "png" : "empty";
  };

  /** Lays the tab out in its window, and waits for a frame there. */
  const show = async () => {
    views.host.show(new Map([[tab.tabId, area]]));
    await call("Runtime.evaluate", {
      expression: "new Promise((drawn) => requestAnimationFrame(drawn))",
      awaitPromise: true,
    });
  };

  return { win, views, tab, facade, call, shoot, show };
};

type World = Awaited<ReturnType<typeof world>>;

const cases = {
  neverShown: ({ shoot }) => shoot(),
  shownThenHidden: async ({ views, show, shoot }) => {
    await show();
    views.host.show(new Map());

    return shoot();
  },
  hiddenWindow: async ({ win, show, shoot }) => {
    await show();
    win.hide();
    await until(() => !win.isVisible());

    return shoot();
  },
  minimizedWindow: async ({ win, show, shoot }) => {
    await show();
    win.minimize();
    await until(() => win.isMinimized());

    return shoot();
  },
  onScreen: async ({ show, shoot }) => {
    await show();

    return shoot();
  },
  busyPage: ({ call, shoot }) => {
    void call("Runtime.evaluate", { expression: "while (true);" });

    return shoot();
  },
  agentLeaves: async ({ call, shoot, facade }) => {
    void call("Runtime.evaluate", { expression: "while (true);" });
    void shoot();

    if (process.platform === "darwin") await until(displayHeld);
    facade.close();

    return "left";
  },
} satisfies Record<string, (on: World) => Promise<string>>;

const run = async () => {
  // One at a time: the display's hold is the whole process's.
  for (const [name, take] of Object.entries(cases)) {
    const on = await world(name);
    const got = await take(on);

    await until(() => !displayHeld());
    const home = on.win.contentView.children.length === 1;

    console.log(`RESULT ${JSON.stringify({ name, got, home })}`);
    on.facade.close();
    on.views.host.destroy(on.tab.tabId);
    on.win.destroy();
  }

  console.log("DONE");
};

app.on("window-all-closed", () => undefined);

app
  .whenReady()
  .then(run)
  .catch((error: Error) => console.log(`FAILED ${String(error)}`))
  .finally(() => app.quit());
