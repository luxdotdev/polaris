import { afterEach, expect, test } from "bun:test";
import type { CommandInstallView } from "../../../shared/commandInstall.ts";
import type { PolarisApi, Result } from "../../../shared/api.ts";
import { standInBridge } from "../bridge.ts";
import {
  changeCommandInstall,
  commandInstallStore,
  dismissCommandInstall,
  refreshCommandInstall,
  resetCommandInstall,
} from "./store.ts";

afterEach(() => {
  standInBridge(null);
  resetCommandInstall();
});

test("an old status read cannot undo the installed state returned by a later action", async () => {
  const absent: CommandInstallView = {
    supported: true,
    available: true,
    dismissed: false,
    links: [
      { location: "user", path: "/fixture/.local/bin/polaris", state: "absent", onPath: true },
    ],
  };

  const installed: CommandInstallView = {
    ...absent,
    links: absent.links.map((link) => ({ ...link, state: "installed" })),
  };

  let resolve: (reply: Result<CommandInstallView>) => void = () => {};

  const pending = new Promise<Result<CommandInstallView>>((done) => {
    resolve = done;
  });

  const api: PolarisApi = {
    request: (method) => {
      // SAFETY: this test calls only the two CommandInstallView-returning methods.
      return (
        method === "commandInstall.get" ? pending : Promise.resolve({ ok: true, value: installed })
      ) as never;
    },
    subscribe: () => () => {},
    onAppEvent: () => () => {},
  };

  standInBridge(api);
  const reading = refreshCommandInstall();
  await changeCommandInstall("install", "user");
  resolve({ ok: true, value: absent });
  await reading;
  expect(commandInstallStore.getState().view?.links[0]?.state).toBe("installed");
});

const viewWith = (state: "absent" | "installed", dismissed: boolean): CommandInstallView => ({
  supported: true,
  available: true,
  dismissed,
  links: [{ location: "user", path: "/fixture/.local/bin/polaris", state, onPath: true }],
});

/** A bridge holding each request until the test answers it, by method. */
const held = () => {
  const waiting: Array<{
    readonly method: string;
    readonly answer: (reply: Result<CommandInstallView>) => void;
  }> = [];

  const api: PolarisApi = {
    request: (method) =>
      // SAFETY: these tests call only CommandInstallView-returning methods.
      new Promise((answer) => waiting.push({ method, answer })) as never,
    subscribe: () => () => {},
    onAppEvent: () => () => {},
  };

  standInBridge(api);

  const answer = (method: string, reply: Result<CommandInstallView>) => {
    const i = waiting.findIndex((w) => w.method === method);

    waiting.splice(i, 1)[0]?.answer(reply);
  };

  return { waiting, answer };
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a refresh asked for during an install runs once the install answers (01-5)", async () => {
  const bridge = held();
  const changing = changeCommandInstall("install", "user");
  const refreshing = refreshCommandInstall();

  expect(bridge.waiting.map((w) => w.method)).toEqual(["commandInstall.change"]);
  bridge.answer("commandInstall.change", { ok: true, value: viewWith("installed", false) });
  await changing;
  await tick();

  expect(bridge.waiting.map((w) => w.method)).toEqual(["commandInstall.get"]);
  bridge.answer("commandInstall.get", { ok: true, value: viewWith("installed", true) });
  await refreshing;
  await tick();

  expect(commandInstallStore.getState().view?.dismissed).toBe(true);
});

test("a dismiss that answers after an install never puts the pre-install view back (01-5)", async () => {
  const bridge = held();
  const dismissing = dismissCommandInstall();
  const changing = changeCommandInstall("install", "user");

  bridge.answer("commandInstall.change", { ok: true, value: viewWith("installed", true) });
  await changing;
  bridge.answer("commandInstall.dismiss", { ok: true, value: viewWith("absent", true) });
  await dismissing;

  expect(commandInstallStore.getState().view?.links[0]?.state).toBe("installed");
});
