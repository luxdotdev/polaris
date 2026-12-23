import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type Command, WorkspaceId } from "@polaris/protocol";
import type { ShowToastOptions } from "@polaris/ui";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry, type FollowUp } from "../routes/commands.ts";
import { hostModel, hostView } from "../routes/fixtures.testing.ts";
import { createNavigation, disposeNavigations } from "../routes/navigation.testing.ts";
import { barHosts } from "../routes/topBar.ts";
import { standInBridge } from "../features/bridge.ts";
import { actAs, CLIENTS } from "../test/client.testing.ts";
import { type AppState, initialState } from "../store/store.ts";
import { afterHiding, createVisibility, hideCommand, workspaceCommands } from "./visibility.ts";

afterEach(disposeNavigations);

// No animation frames under bun test; the switch timer only needs the function to exist.
globalThis.requestAnimationFrame ??= () => 0;

const ws = (id: string) => WorkspaceId.make(id);

const setup = (opts: { readonly hiddenB?: boolean } = {}) => {
  const app = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView("local"), hostView("studio")],
    hostModels: {
      local: hostModel([{ id: "a" }, { id: "b", hidden: opts.hiddenB ?? false }, { id: "c" }]),
      studio: hostModel([{ id: "s" }]),
    },
  }));

  const navigation = createNavigation({ app, storage: null });
  const sent: Array<{ hostKey: string; command: Command }> = [];
  const toasts: Array<ShowToastOptions> = [];
  let accept = true;

  const send = (hostKey: string, command: Command) => {
    sent.push({ hostKey, command });

    return Promise.resolve(accept);
  };

  const input = {
    app: app.getState,
    navigation,
    send,
    notify: (t: ShowToastOptions) => void toasts.push(t),
  };

  return {
    app,
    navigation,
    sent,
    toasts,
    input,
    visibility: createVisibility(input),
    refuse: () => {
      accept = false;
    },
  };
};

const hiding = (workspaceId: string, hidden: boolean) =>
  hideCommand({ hostKey: "local", workspaceId: ws(workspaceId) }, hidden);

describe("unpinning a Workspace", () => {
  test("sends SetWorkspaceHidden to its Host, and nothing else", async () => {
    const { visibility, sent, navigation } = setup();

    navigation.actions.selectWorkspace({ hostKey: "local", workspaceId: ws("a") });
    expect(await visibility.hide({ hostKey: "local", workspaceId: ws("c") })).toBe(true);
    expect(sent.map((s) => s.hostKey)).toEqual(["local"]);
    expect(sent[0]?.command).toMatchObject(hiding("c", true));
    // Another Workspace was open: the view stays.
    expect(navigation.current().workspaceId).toEqual(ws("a"));
  });

  test("says what happened, and Undo pins it again and reopens it", async () => {
    const { visibility, toasts, sent, navigation } = setup();
    const target = { hostKey: "local", workspaceId: ws("b") };

    navigation.actions.selectWorkspace(target);
    await visibility.hide(target);
    expect(toasts[0]?.title).toBe("Unpinned b");
    expect(toasts[0]?.message).toBe("It's still in All, and nothing was deleted.");

    toasts[0]?.action?.onAction();
    expect(sent.at(-1)?.command).toMatchObject(hiding("b", false));
    expect(navigation.current().workspaceId).toEqual(ws("b"));
  });

  test("a refusal shows no toast; an already unpinned one isn't sent again", async () => {
    const refused = setup();

    refused.refuse();
    expect(await refused.visibility.hide({ hostKey: "local", workspaceId: ws("a") })).toBe(false);
    expect(refused.toasts).toEqual([]);

    const hidden = setup({ hiddenB: true });

    expect(await hidden.visibility.hide({ hostKey: "local", workspaceId: ws("b") })).toBe(false);
    expect(hidden.sent).toEqual([]);
  });

  test("the next chip, else the one before, else nothing (the Host itself)", () => {
    const { app } = setup();
    const state = app.getState();
    const bar = barHosts({ hosts: state.hosts, models: state.hostModels });

    // Bar order: studio first, this Mac last.
    expect(afterHiding(bar, { hostKey: "studio", workspaceId: ws("s") })).toEqual({
      hostKey: "local",
      workspaceId: ws("a"),
    });
    expect(afterHiding(bar, { hostKey: "local", workspaceId: ws("c") })).toEqual({
      hostKey: "local",
      workspaceId: ws("b"),
    });

    const alone = barHosts({
      hosts: [hostView("local")],
      models: { local: hostModel([{ id: "a" }]) },
    });

    expect(afterHiding(alone, { hostKey: "local", workspaceId: ws("a") })).toBeNull();
  });
});

const palette = (s: ReturnType<typeof setup>) => {
  const registry = createCommandRegistry({ platform: "mac" });
  const followUps: Array<FollowUp> = [];

  registry.provide(() => {
    const { workspaceId } = s.navigation.current();

    return workspaceId === null ? {} : { keys: ["workspace"], values: { workspace: workspaceId } };
  });
  registry.contribute(workspaceCommands({ ...s.input, visibility: s.visibility }));
  registry.onFollowUp((f) => void followUps.push(f));

  return { registry, followUps, titles: () => registry.palette().map((r) => r.title) };
};

describe("the Command Palette's Workspace commands", () => {
  test("unpin the open Workspace, or pin it when it isn't", () => {
    const s = setup({ hiddenB: true });
    const { titles, registry } = palette(s);

    s.navigation.actions.selectWorkspace({ hostKey: "local", workspaceId: ws("a") });
    expect(titles()).toContain("Unpin a from the top bar");
    expect(titles()).not.toContain("Pin a to the top bar");

    s.navigation.actions.selectWorkspace({ hostKey: "local", workspaceId: ws("b") });
    expect(titles()).toContain("Pin b to the top bar");
    expect(registry.runAny("workspace.show")).toBe(true);
    expect(s.sent[0]?.command).toMatchObject(hiding("b", false));
  });

  test("unpin any pinned Workspace by name, on any Host", () => {
    const s = setup({ hiddenB: true });
    const { registry, followUps } = palette(s);

    expect(registry.runAny("workspace.hideOther")).toBe(true);
    expect(followUps[0]?.choices.map((c) => c.title)).toEqual(["s", "a", "c"]);
    expect(followUps[0]?.choices[0]?.detail).toBe("studio");

    followUps[0]?.choices[0]?.run();
    expect(s.sent[0]).toMatchObject({ hostKey: "studio", command: hiding("s", true) });
  });

  test("pinning by name lists only unpinned ones, and only when there are any", () => {
    const none = palette(setup());

    expect(none.titles()).not.toContain("Pin a workspace to the top bar…");

    const s = setup({ hiddenB: true });
    const { registry, followUps, titles } = palette(s);

    expect(titles()).toContain("Pin a workspace to the top bar…");
    registry.runAny("workspace.showHidden");
    expect(followUps[0]?.choices.map((c) => c.title)).toEqual(["b"]);
    followUps[0]?.choices[0]?.run();
    expect(s.sent[0]).toMatchObject({ hostKey: "local", command: hiding("b", false) });
  });
});

// ENG-1705: Workspace edits are local-only; a Linked Device is refused before anything moves.
describe.each(CLIENTS)("in the %s", (client) => {
  const web = client === "Web App";

  beforeEach(() => actAs(client));
  afterEach(() => standInBridge(null));

  test("unpinning the open Workspace leaves it open where the Client can't unpin", async () => {
    const { visibility, sent, navigation } = setup();
    const target = { hostKey: "local", workspaceId: ws("b") };

    navigation.actions.selectWorkspace(target);

    expect(await visibility.hide(target)).toBe(!web);
    expect(navigation.current().workspaceId).toEqual(ws(web ? "b" : "c"));
    expect(sent).toHaveLength(web ? 0 : 1);
  });

  test("pinning a Workspace sends nothing where the Client can't", async () => {
    const { visibility, sent } = setup({ hiddenB: true });

    expect(await visibility.show({ hostKey: "local", workspaceId: ws("b") })).toBe(!web);
    expect(sent).toHaveLength(web ? 0 : 1);
  });

  test("the palette offers Unpin and Pin only where the Client can send them", () => {
    const s = setup({ hiddenB: true });
    const { titles } = palette(s);

    s.navigation.actions.selectWorkspace({ hostKey: "local", workspaceId: ws("a") });

    for (const title of ["Unpin a from the top bar", "Pin a workspace to the top bar…"])
      expect(titles().includes(title)).toBe(!web);
  });
});
