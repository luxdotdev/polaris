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
import { resetResourcesClient, type ResourcesClient, setResourcesClient } from "../resources.ts";
import { ConstellationsPage } from "./ConstellationsPage.tsx";
import { HostResources } from "./HostResources.tsx";
import { dismissToast } from "@polaris/ui";

afterEach(() => {
  cleanup();
  resetResourcesClient();
  dismissToast();
});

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

const appStore = (state: "connected" | "reconnecting" = "connected") =>
  createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView("studio", state)],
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

describe("A Host's resources: refusals, broken requests and a Host away (13-9)", () => {
  test("a Daemon without resources says so and offers nothing to add", async () => {
    answering(() => ({
      ok: false,
      error: { code: "Unsupported", message: "Resources need a newer daemon" },
    }));
    await mount(<HostResources hostKey="studio" />);

    expect(screen.getByText("Resources need a newer daemon")).not.toBeNull();
    expect(screen.queryByText(/Couldn't read resources/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Add resource" })).toBeNull();
  });

  test("a read whose request rejects says it couldn't read, not Reading… for good", async () => {
    setResourcesClient({
      get: () => Promise.reject(new Error("bridge gone")),
      declare: () => Promise.reject(new Error("bridge gone")),
      remove: () => Promise.reject(new Error("bridge gone")),
      release: () => Promise.reject(new Error("bridge gone")),
      setCap: () => Promise.reject(new Error("bridge gone")),
    });
    await mount(<HostResources hostKey="studio" />);

    expect(screen.queryByText("Reading resources…")).toBeNull();
    expect(screen.getByText(/Couldn't read resources: bridge gone/)).not.toBeNull();
  });

  test("a refused Remove that a newer one superseded doesn't read over the newer one", async () => {
    const daemon = heldClient();
    await mount(<HostResources hostKey="studio" />);
    await daemon.answer("get", { ok: true, value: snapshot(["bench", "smoke"]) });

    for (const row of screen.getAllByTestId("host-resource"))
      fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    await daemon.answer("remove", TIMEOUT);

    expect(daemon.waiting.map((w) => w.call)).toEqual(["remove"]);
  });

  test("a Host that isn't connected isn't asked", async () => {
    const daemon = heldClient();
    await mount(<HostResources hostKey="studio" />, appStore("reconnecting"));

    expect(daemon.waiting).toEqual([]);
  });

  test("a Host that drops keeps its last list on show, with nothing to change it", async () => {
    const daemon = heldClient();
    const store = await mount(<HostResources hostKey="studio" />);
    await daemon.answer("get", { ok: true, value: snapshot(["bench"]) });

    await act(async () => store.setState({ hosts: [hostView("studio", "reconnecting")] }));

    expect(names()).toEqual(["bench"]);
    expect(screen.getByRole("button", { name: "Remove" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Add resource" })).toHaveProperty("disabled", true);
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

describe("Settings → Constellations → Workers at once, a Host that drops (13-9)", () => {
  test("drops its slots from the totals and its row says Offline", async () => {
    answering(() => ({ ok: true, value: snapshot([]) }));
    const store = await mount(<ConstellationsPage />);
    const card = () => within(screen.getByTestId("workers-at-once"));

    expect(card().getByText("0 working · 4 free")).not.toBeNull();
    await act(async () => store.setState({ hosts: [hostView("studio", "reconnecting")] }));

    expect(card().queryByText(/working ·/)).toBeNull();
    expect(card().getByText("Offline")).not.toBeNull();
  });
});
