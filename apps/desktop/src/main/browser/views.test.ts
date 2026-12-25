import { describe, expect, test } from "bun:test";
import { Schema } from "effect";

const Outcome = Schema.fromJsonString(
  Schema.Struct({
    loaded: Schema.Array(Schema.String),
    routed: Schema.Boolean,
    contents: Schema.Boolean,
    where: Schema.Array(Schema.String),
    visible: Schema.Boolean,
  })
);

const here = (path: string) => JSON.stringify(new URL(path, import.meta.url).pathname);

/**
 * Runs `electronViews` in a child Bun with `electron` mocked, through `scenario`. The page records
 * every `loadURL`; `setups` holds each partition setup, in order, for the scenario to settle.
 */
const throughViews = (scenario: string) => {
  const source = `
    import { mock } from "bun:test";
    const loaded = [];
    const anything = new Proxy({}, { get: () => () => {} });
    mock.module("electron", () => ({
      session: { fromPartition: () => anything },
      WebContentsView: class {
        webContents = new Proxy({
          loadURL: async (url) => void loaded.push(url),
          getURL: () => "",
          isDestroyed: () => false,
          navigationHistory: { canGoBack: () => false, canGoForward: () => false },
        }, { get: (target, key) => target[key] ?? (() => {}) });
        setVisible(on) { this.visible = on; }
        setBounds(bounds) { this.bounds = bounds; }
      },
    }));
    const { electronViews } = await import(${here("./views.ts")});
    /** Windows as Electron keeps them: a view sits in each it was added to, until removed. */
    const windowOf = () => {
      const children = new Set();
      return {
        children,
        isDestroyed: () => false,
        contentView: {
          addChildView: (view) => void children.add(view),
          removeChildView: (view) => void children.delete(view),
        },
      };
    };
    const windows = { main: windowOf(), popout: windowOf() };
    const setups = [];
    const views = electronViews({
      window: (home) => windows[home ?? "main"] ?? null,
      onKey: () => false,
      configureSession: () => {
        const setup = Promise.withResolvers();
        setups.push(setup);
        return setup.promise;
      },
      onChange: () => {},
      onPopup: () => {},
    });
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    ${scenario}
    await tick();
    const routed = views.routing.isRouted("tab-1");
    const contents = views.contentsOf("tab-1") !== null;
    const [view] = [...windows.main.children, ...windows.popout.children];
    const where = Object.keys(windows).filter((name) => windows[name].children.size > 0);
    console.log(JSON.stringify({ where, visible: view?.visible ?? false, loaded: loaded.map((url) => url.startsWith("data:") ? "failure page" : url), routed, contents }));
  `;

  const child = Bun.spawnSync([process.execPath, "-e", source], {
    cwd: new URL(".", import.meta.url).pathname,
    stdout: "pipe",
    stderr: "pipe",
  });

  expect({ exitCode: child.exitCode, stderr: child.stderr.toString() }).toMatchObject({
    exitCode: 0,
  });

  return Schema.decodeUnknownSync(Outcome)(child.stdout.toString().trim().split("\n").at(-1));
};

describe("a Host removed while a tab sets up, then added again", () => {
  const removedAndAdded = `
    views.host.create({ tabId: "tab-1", url: "http://localhost:3000/" }, { hostKey: "rpi", workspaceId: "w" });
    await tick();
    views.retireHost("rpi");
    views.host.reload("tab-1", false);
    await tick();
  `;

  test.each([
    [
      "before",
      `setups[0].reject(new Error("rpi was removed")); await tick(); setups[1]?.resolve();`,
    ],
    [
      "after",
      `setups[1]?.resolve(); await tick(); setups[0].reject(new Error("rpi was removed"));`,
    ],
  ])(
    "the stale setup failing %s the new one succeeds leaves the new load in place and the tab routed",
    (_, settle) => {
      const outcome = throughViews(`${removedAndAdded} ${settle}`);

      expect(outcome).toMatchObject({
        loaded: ["failure page", "http://localhost:3000/"],
        routed: true,
        contents: true,
      });
    }
  );
});

describe("a tab moved to another window", () => {
  const opened = `
    views.host.create({ tabId: "tab-1", url: "http://localhost:3000/" }, { hostKey: "mac", workspaceId: "w" }, null);
    await tick();
    setups[0].resolve();
    await tick();
    const area = new Map([["tab-1", { x: 0, y: 0, width: 800, height: 600 }]]);
    views.host.show(area);
  `;

  test("its page is in that window alone, hidden until laid out there, and never loads again", () => {
    expect(throughViews(`${opened} views.host.move("tab-1", "popout");`)).toMatchObject({
      where: ["popout"],
      visible: false,
      loaded: ["http://localhost:3000/"],
    });

    expect(
      throughViews(`${opened} views.host.move("tab-1", "popout"); views.host.show(area);`)
    ).toMatchObject({ where: ["popout"], visible: true });
  });

  test("closed there, no window keeps it", () => {
    const closed = `${opened} views.host.move("tab-1", "popout"); views.host.destroy("tab-1");`;

    expect(throughViews(closed).where).toEqual([]);
  });
});
