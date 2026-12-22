import "../../../test/dom.testing.ts";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { bindRefactors, RefactorController } from "../refactors/controller.ts";
import { isBusy } from "../refactors/phase.ts";
import { RefactorCoordinator } from "../refactors/coordinator.ts";
import type { DraftGroup } from "../refactors/group.ts";
import { memoryGroups } from "../refactors/storage.ts";
import { doc, fixture, proposal } from "../refactors/testing.ts";
import { RefactorPreview } from "./RefactorPreview.tsx";
import { RefactorRecovery } from "./RefactorRecovery.tsx";

beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
});

let unbind = () => {};

afterEach(() => {
  cleanup();
  unbind();
});

const MANY = ["/checkout/src/backoff.ts", "/checkout/src/delay.ts", "/checkout/src/retry.ts"];

const partial = (): DraftGroup => ({
  format: 2,
  id: "group",
  operationId: "operation",
  hostKey: "local",
  revision: 0,
  updatedAt: Date.now(),
  fingerprint: "f".repeat(64),
  proposal: { ...proposal(), label: "Rename BASE_DELAY_MS to RETRY_DELAY_MS" },
  originals: MANY.map((path) => doc(path, "before", false)),
  documents: MANY.map((path) => doc(path, "after", false)),
  touched: MANY,
  state: "partial",
  outcome: null,
  message: "",
});

/** Both surfaces over one controller whose Host can be dropped and brought back. */
const mount = () => {
  const f = fixture();
  let up = true;

  const coordinator = new RefactorCoordinator(
    memoryGroups(),
    { ...f.port, connected: () => up },
    "utf-16"
  );

  const controller = new RefactorController("local", coordinator);
  const store = createStore<AppState>(() => initialState);

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  unbind = bindRefactors(controller, "/checkout");

  const surfaces = () => (
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <RefactorPreview hostKey="local" root="/checkout" />
      <RefactorRecovery hostKey="local" root="/checkout" />
    </AppProvider>
  );

  const view = render(surfaces());

  return {
    f,
    coordinator,
    controller,
    drop: () => void (up = false),
    reconnect: () => {
      up = true;
      view.rerender(surfaces());
    },
  };
};

const page = () => within(document.body);

const acceptButton = () =>
  within(page().getByTestId("rename-preview"))
    .getAllByRole("button")
    .find((b) => b.textContent?.startsWith("Rename") || b.textContent?.startsWith("Apply"));

/** Resolves once `controller` is doing nothing: at once if it already isn't. */
const idle = ({ state }: RefactorController) =>
  new Promise<void>((resolve) => {
    if (!isBusy(state.getState().phase)) return resolve();

    const stop = state.subscribe(({ phase }) => {
      if (isBusy(phase)) return;
      stop();
      resolve();
    });
  });

describe("the refactor preview and the recovery strip (06-1)", () => {
  test("while a preview is prepared, the strip says so", async () => {
    const { f, coordinator, controller } = mount();
    let open: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (open = resolve));
    const preview = coordinator.preview.bind(coordinator);
    coordinator.preview = async (p) => {
      await held;

      return preview(p);
    };

    const offered = controller.offer(f.proposal);
    await act(async () => undefined);

    expect(page().getByTestId("refactor-recovery").textContent).toContain(
      "Preparing the refactor preview…"
    );
    open();
    await act(() => offered);
    expect(page().queryByText("Preparing the refactor preview…")).toBeNull();
  });

  test("an accept that failed while the Host was away keeps saying so, and Accept tries again", async () => {
    const { f, controller, drop, reconnect } = mount();
    await act(() => controller.offer(f.proposal));
    drop();
    await act(() => controller.accept());

    expect(page().getByRole("alert").textContent).toContain("Can't reach");
    reconnect();
    expect(page().getByRole("alert").textContent).toContain("Can't reach");
    const accept = acceptButton();

    expect(accept?.hasAttribute("disabled")).toBe(false);
    await act(async () => {
      if (accept !== undefined) fireEvent.click(accept);
      await idle(controller);
    });
    expect(controller.state.getState().group?.state).toBe("applied");
    expect(page().queryByTestId("rename-preview")).toBeNull();
  });

  test("a recovery failure beside a group that needs the user offers Dismiss too", () => {
    const { controller } = mount();
    act(() => controller.state.setState({ group: partial(), error: "Error: The Host refused." }));
    const strip = page().getByTestId("refactor-recovery");

    expect(
      within(strip)
        .getAllByRole("button")
        .map((b) => b.textContent)
    ).toEqual(["Check again", "Undo", "Dismiss"]);
    fireEvent.click(within(strip).getByRole("button", { name: "Dismiss" }));
    expect(controller.state.getState().error).toBeNull();
    expect(page().getByTestId("refactor-recovery").textContent).not.toContain("Host refused");
  });
});
