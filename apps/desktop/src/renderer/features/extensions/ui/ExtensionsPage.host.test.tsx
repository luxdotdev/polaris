import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Pairing, PairingId } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import type { ConnectionState } from "@polaris/protocol";
import { installFakeBridge, type FakeBridge } from "../../../test/bridge.testing.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { ExtensionsPage } from "./ExtensionsPage.tsx";

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
});

afterEach(cleanup);

/** A synthetic pairing string: the reveal shows whatever the Host sent. */
const SECRET = "polaris-pair:synthetic-test-value";

const answerPair = () =>
  fake.answer("extensions.pair", ({ name, grant }) => ({
    ok: true,
    value: {
      pairing: new Pairing({
        id: PairingId.make("pair_new"),
        name,
        grant,
        createdAt: "2026-10-01T00:00:00.000Z",
        lastUsedAt: null,
        revokedAt: null,
      }),
      token: "synthetic-token",
      pairingString: SECRET,
    },
  }));

const hostIn = (
  state: ConnectionState,
  epoch = 1,
  capabilities: ReadonlyArray<"extensions"> = []
) => {
  const host = hostView("mac", state);

  return { ...host, label: "Mac Studio", status: { ...host.status, epoch, capabilities } };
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

  const move = (next: ConnectionState, epoch: number) =>
    act(() =>
      store.setState({ hosts: [hostIn(next, epoch, next === "connected" ? ["extensions"] : [])] })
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
  expect(view.getByText("Mac Studio isn't connected; its extensions show once it is")).toBeTruthy();

  move("connected", 2);
  await view.findByText("No extensions paired with Mac Studio");
  expect(view.queryByTestId("pairing-reveal")).toBeNull();
  expect(view.queryByText(SECRET)).toBeNull();
});

test("a Host that has not connected yet shows the not-connected card and asks for nothing", () => {
  fake.answerOk("extensions.list", []);
  const { view } = mount("reconnecting");

  expect(view.getByText("Mac Studio isn't connected; its extensions show once it is")).toBeTruthy();
  expect(fake.sent("extensions.list")).toEqual([]);
});
