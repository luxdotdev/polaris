import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { HostId, HostInfo, Pairing, PairingId, Timestamp } from "@polaris/protocol";
import { Schema } from "effect";
import { createStore } from "zustand/vanilla";
import type { ConnectionState } from "@polaris/protocol";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import { installFakeBridge, type FakeBridge } from "../../../test/bridge.testing.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { inspectionView } from "../../../../shared/inspectionView.ts";
import { standInBridge } from "../../bridge.ts";
import { ExtensionsPage } from "./ExtensionsPage.tsx";

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

/** A synthetic pairing string: the reveal shows whatever the Host sent. */
const SECRET = "polaris-pair:synthetic-test-value";

const pairing = (
  id: string,
  name: string,
  revokedAt: string | null = null,
  grant: Pairing["grant"] = ["read"]
) =>
  new Pairing({
    id: PairingId.make(id),
    name,
    grant,
    createdAt: "2026-10-01T00:00:00.000Z",
    lastUsedAt: null,
    revokedAt,
  });

const answerPair = () =>
  fake.answer("extensions.pair", ({ name, grant }) => ({
    ok: true,
    value: {
      pairing: pairing("pair_new", name, null, grant),
      token: "synthetic-token",
      pairingString: SECRET,
    },
  }));

/** A promise the test settles by hand, for a reply that arrives late. */
const deferred = <A,>() => {
  let settle: (value: A) => void = () => undefined;

  const promise = new Promise<A>((resolve) => {
    settle = resolve;
  });

  return { promise, settle };
};

const daemon = (hostId: string) =>
  HostInfo.make({
    hostId: HostId.make(hostId),
    hostname: "synthetic",
    platform: "darwin-arm64",
    daemonVersion: "test",
    homeDir: "/fixture",
    startedAt: Timestamp.make("2026-10-01T00:00:00.000Z"),
  });

const hostIn = (
  state: ConnectionState,
  epoch = 1,
  capabilities: ReadonlyArray<"extensions"> = [],
  hostId = "daemon-a"
) => {
  const host = hostView("mac", state);

  return {
    ...host,
    label: "Vega Studio",
    status: { ...host.status, epoch, capabilities, host: daemon(hostId) },
  };
};

/** The real page over a store whose one Host the test moves between Connection States. */
const mount = (state: ConnectionState) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostIn(state, 1, state === "connected" ? ["extensions"] : [])],
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });
  const commands = createCommandRegistry({ platform: "mac" });

  const view = within(
    render(
      <AppProvider value={{ connection, navigation, commands }}>
        <ExtensionsPage />
      </AppProvider>
    ).container
  );

  const move = (next: ConnectionState, epoch: number, hostId = "daemon-a") =>
    act(() =>
      store.setState({
        hosts: [hostIn(next, epoch, next === "connected" ? ["extensions"] : [], hostId)],
      })
    );

  return { view, move };
};

/** Pairs "Phone shortcuts" and waits for the one-time reveal. */
const pairAndReveal = async (view: ReturnType<typeof mount>["view"]) => {
  fireEvent.click(await view.findByRole("button", { name: "Pair an extension" }));
  const field = view.getByLabelText("Name");
  act(() => field.focus());
  fireEvent.change(field, { target: { value: "Phone shortcuts" } });
  fireEvent.keyUp(field, { key: "a" });
  fireEvent.click(view.getByRole("button", { name: "Pair" }));
  await view.findByTestId("pairing-reveal");
};

test("the one-time reveal survives a reconnect blip", async () => {
  fake.answerOk("extensions.list", []);
  answerPair();
  const { view, move } = mount("connected");
  await pairAndReveal(view);

  move("reconnecting", 1);
  expect(view.getByTestId("pairing-string").textContent).toBe(SECRET);

  move("connected", 2);
  expect(view.getByTestId("pairing-string").textContent).toBe(SECRET);
});

test("a Host that goes offline drops the reveal, and it does not come back on reconnect", async () => {
  fake.answerOk("extensions.list", []);
  answerPair();
  const { view, move } = mount("connected");
  await pairAndReveal(view);

  move("reconnecting", 1);
  move("offline", 1);
  expect(view.queryByTestId("pairing-reveal")).toBeNull();
  expect(
    view.getByText("Vega Studio isn't connected; its extensions show once it is")
  ).toBeTruthy();

  move("connected", 2);
  await view.findByText("No extensions paired with Vega Studio");
  expect(view.queryByTestId("pairing-reveal")).toBeNull();
  expect(view.queryByText(SECRET)).toBeNull();
});

test("a Host that has not connected yet shows the not-connected card and asks for nothing", () => {
  fake.answerOk("extensions.list", []);
  const { view } = mount("reconnecting");

  expect(
    view.getByText("Vega Studio isn't connected; its extensions show once it is")
  ).toBeTruthy();
  expect(fake.sent("extensions.list")).toEqual([]);
});

test("a reconnect under the same Host key to a different Daemon drops the reveal and the list", async () => {
  fake.answerOk("extensions.list", [pairing("pair_old", "Old daemon's tablet")]);
  answerPair();
  const { view, move } = mount("connected");
  await pairAndReveal(view);
  expect(view.getByText("Old daemon's tablet")).toBeTruthy();

  const fresh = deferred<Result<RequestOutput<"extensions.list">>>();
  fake.answer("extensions.list", () => fresh.promise);
  move("reconnecting", 1);
  move("connected", 2, "daemon-b");

  // Gone at once, not only once the new Daemon's list arrives.
  expect(view.getByText("Asking Vega Studio…")).toBeTruthy();
  expect(view.queryByText(SECRET)).toBeNull();
  expect(view.queryByText("Old daemon's tablet")).toBeNull();

  await act(async () => {
    fresh.settle({ ok: true, value: [pairing("pair_new", "Daemon B's own pairing")] });
    await fresh.promise;
  });
  expect(view.getByText("Daemon B's own pairing")).toBeTruthy();
  expect(view.queryByTestId("pairing-reveal")).toBeNull();
  expect(view.queryByText(SECRET)).toBeNull();
});

test("a reconnect to the same Daemon keeps the reveal and reloads the list", async () => {
  fake.answerOk("extensions.list", []);
  answerPair();
  const { view, move } = mount("connected");
  await pairAndReveal(view);

  fake.answerOk("extensions.list", [
    pairing("pair_new", "Phone shortcuts"),
    pairing("pair_cli", "Paired from the CLI"),
  ]);
  move("reconnecting", 1);
  expect(fake.sent("extensions.list")).toHaveLength(1);
  move("connected", 2);

  await view.findByText("Paired from the CLI");
  expect(view.getByTestId("pairing-string").textContent).toBe(SECRET);
  expect(fake.sent("extensions.list")).toHaveLength(2);
});

test("a reload that shows the revealed Pairing revoked drops its pairing string", async () => {
  fake.answerOk("extensions.list", []);
  answerPair();
  const { view, move } = mount("connected");
  await pairAndReveal(view);

  fake.answerOk("extensions.list", [
    pairing("pair_new", "Phone shortcuts", "2026-10-02T00:00:00.000Z"),
  ]);
  move("reconnecting", 1);
  move("connected", 2);

  await view.findByText("No extensions paired with Vega Studio");
  expect(view.queryByText(SECRET)).toBeNull();
});

test("a pair reply from an earlier connection is dropped", async () => {
  fake.answerOk("extensions.list", []);
  const late = deferred<Result<RequestOutput<"extensions.pair">>>();
  fake.answer("extensions.pair", () => late.promise);
  const { view, move } = mount("connected");

  fireEvent.click(await view.findByRole("button", { name: "Pair an extension" }));
  const field = view.getByLabelText("Name");
  act(() => field.focus());
  fireEvent.change(field, { target: { value: "Phone shortcuts" } });
  fireEvent.keyUp(field, { key: "a" });
  fireEvent.click(view.getByRole("button", { name: "Pair" }));
  expect(fake.sent("extensions.pair")).toHaveLength(1);

  move("reconnecting", 1);
  move("connected", 2);
  await act(async () => {
    late.settle({
      ok: true,
      value: { pairing: pairing("pair_new", "Phone shortcuts"), token: "t", pairingString: SECRET },
    });
    await late.promise;
  });
  // The form takes input again only once the late reply has been dealt with.
  await waitFor(() =>
    expect(view.getByRole("button", { name: "Pair" })).toHaveProperty("disabled", false)
  );

  expect(view.queryByTestId("pairing-reveal")).toBeNull();
  expect(view.queryByText(SECRET)).toBeNull();
});

test("a list reply from an earlier connection is dropped", async () => {
  const late = deferred<Result<RequestOutput<"extensions.list">>>();
  fake.answer("extensions.list", () => late.promise);
  const { view, move } = mount("connected");
  await view.findByText("Asking Vega Studio…");

  fake.answerOk("extensions.list", []);
  move("reconnecting", 1);
  move("connected", 2);
  await view.findByText("No extensions paired with Vega Studio");

  await act(async () => {
    late.settle({ ok: true, value: [pairing("pair_stale", "Stale tablet")] });
    await late.promise;
  });

  expect(view.queryByText("Stale tablet")).toBeNull();
  expect(view.getByText("No extensions paired with Vega Studio")).toBeTruthy();
});

/** The desktop_view outline of the page as it is now. */
const outline = () =>
  Schema.decodeUnknownSync(Schema.String)(
    window.eval(`(${inspectionView.toString()}).call(globalThis)`)
  );

test("a failed reload drops the reveal's pairing string, offers Try again, and the string never returns", async () => {
  fake.answerOk("extensions.list", []);
  answerPair();
  const { view, move } = mount("connected");
  await pairAndReveal(view);

  fake.refuse("extensions.list", { code: "Timeout", message: "Vega Studio didn't answer" });
  move("reconnecting", 1);
  move("connected", 2);

  await view.findByText("Vega Studio didn't answer");
  expect(view.queryByText(SECRET)).toBeNull();
  expect(outline()).not.toContain(SECRET);

  fake.answerOk("extensions.list", [pairing("pair_new", "Phone shortcuts")]);
  fireEvent.click(view.getByRole("button", { name: "Try again" }));
  await view.findByText("Phone shortcuts");
  expect(fake.sent("extensions.list")).toHaveLength(3);
  expect(view.queryByTestId("pairing-reveal")).toBeNull();

  move("reconnecting", 2);
  move("connected", 3);
  await view.findByText("Phone shortcuts");
  expect(view.queryByTestId("pairing-reveal")).toBeNull();
  expect(view.queryByText(SECRET)).toBeNull();
  expect(outline()).not.toContain(SECRET);
});
