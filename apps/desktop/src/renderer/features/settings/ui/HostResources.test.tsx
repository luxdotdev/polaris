import "../../../test/dom.testing.ts";
import { HostId } from "@polaris/protocol";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Result } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { resourcesFromSnapshot } from "../../../store/hostResources.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import type { HostResourcesSnapshot } from "../model/resources.ts";
import { type ResourcesClient, setResourcesClient } from "../resources.ts";
import { ConstellationsPage } from "./ConstellationsPage.tsx";
import { HostResources } from "./HostResources.tsx";

afterEach(cleanup);

const HOST = HostId.make("studio-id");

const snapshot = (names: ReadonlyArray<string>): HostResourcesSnapshot => ({
  resources: names.map((name) => ({ hostId: HOST, name, capacity: 1 })),
  resourceLeases: [],
  waiting: [],
  overdueLeaseIds: [],
  workerCap: { cap: 4, default: 4, working: 0, waiting: 0 },
});

type Reply = Result<HostResourcesSnapshot>;

/** A Daemon whose every answer waits until the test gives it, in the order asked. */
const heldClient = () => {
  const waiting: Array<{ readonly call: string; readonly answer: (reply: Reply) => void }> = [];

  const hold = (call: string) => () =>
    new Promise<Reply>((answer) => {
      waiting.push({ call, answer });
    });

  const client: ResourcesClient = {
    get: hold("get"),
    declare: hold("declare"),
    remove: hold("remove"),
    release: hold("release"),
    setCap: hold("setCap"),
  };

  setResourcesClient(client);

  const answer = async (call: string, reply: Reply) => {
    const i = waiting.findIndex((w) => w.call === call);

    await act(async () => waiting.splice(i, 1)[0]?.answer(reply));
  };

  return { waiting, answer };
};

const answering = (reply: (hostKey: string) => Reply) =>
  setResourcesClient({
    get: (hostKey) => Promise.resolve(reply(hostKey)),
    declare: (hostKey) => Promise.resolve(reply(hostKey)),
    remove: (hostKey) => Promise.resolve(reply(hostKey)),
    release: (hostKey) => Promise.resolve(reply(hostKey)),
    setCap: (hostKey) => Promise.resolve(reply(hostKey)),
  });

const appStore = () =>
  createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView("studio")],
    hostModels: { studio: { ...hostModel([]), resources: resourcesFromSnapshot() } },
  }));

const mount = async (node: React.ReactNode, store: StoreApi<AppState> = appStore()) => {
  await act(async () => {
    render(
      <AppProvider
        value={{
          connection: {
            store,
            openSession: () => () => undefined,
            setDensity: () => undefined,
            setAppearance: () => undefined,
          },
          navigation: createNavigation({ app: store, storage: null }),
          commands: createCommandRegistry({ platform: "mac" }),
        }}
      >
        {node}
      </AppProvider>
    );
  });

  return store;
};

const TIMEOUT: Reply = { ok: false, error: { code: "Timeout", message: "The host didn't answer" } };

const names = () => screen.queryAllByTestId("host-resource").map((el) => el.dataset.resource);

describe("A Host's resources (13-9)", () => {
  test("while the first read is out the card says so rather than standing empty", async () => {
    heldClient();
    await mount(<HostResources hostKey="studio" />);

    expect(screen.getByText("Reading resources…")).not.toBeNull();
  });

  test("a read that fails says why", async () => {
    answering(() => TIMEOUT);
    await mount(<HostResources hostKey="studio" />);

    expect(screen.getByText(/The host didn't answer/)).not.toBeNull();
  });

  test("a read the feed asked for before a Remove never brings the resource back", async () => {
    const daemon = heldClient();
    const store = await mount(<HostResources hostKey="studio" />);

    await daemon.answer("get", { ok: true, value: snapshot(["bench", "smoke"]) });
    expect(names()).toEqual(["bench", "smoke"]);

    // The feed moves: a second read goes out and stays pending.
    await act(async () =>
      store.setState((s) => ({
        hostModels: { studio: { ...s.hostModels.studio!, resources: resourcesFromSnapshot() } },
      }))
    );
    fireEvent.click(
      within(screen.getAllByTestId("host-resource")[1]!).getByRole("button", { name: "Remove" })
    );
    await daemon.answer("remove", { ok: true, value: snapshot(["bench"]) });
    await daemon.answer("get", { ok: true, value: snapshot(["bench", "smoke"]) });

    expect(names()).toEqual(["bench"]);
  });

  test("a refetch that fails keeps the last list on show", async () => {
    const daemon = heldClient();
    const store = await mount(<HostResources hostKey="studio" />);

    await daemon.answer("get", { ok: true, value: snapshot(["bench"]) });
    await act(async () =>
      store.setState((s) => ({
        hostModels: { studio: { ...s.hostModels.studio!, resources: resourcesFromSnapshot() } },
      }))
    );
    await daemon.answer("get", TIMEOUT);

    expect(names()).toEqual(["bench"]);
  });
});

describe("Settings → Constellations → Workers at once (13-9)", () => {
  test("a read that times out says so; only a Daemon that refuses doesn't run workers", async () => {
    answering(() => TIMEOUT);
    await mount(<ConstellationsPage />);
    const card = within(screen.getByTestId("workers-at-once"));

    expect(card.queryByText("This daemon doesn't run workers")).toBeNull();
    expect(card.getByText(/Couldn't read workers/)).not.toBeNull();
  });
});
