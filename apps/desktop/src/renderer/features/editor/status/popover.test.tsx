import "../../../test/dom.testing.ts";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { LanguageApi, PolarisApi } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { standInBridge } from "../../bridge.ts";
import { fileKey } from "../model/drafts.ts";
import { file, HOST, running, runtimes } from "./fixtures.testing.ts";
import { LanguageStatus } from "./LanguageStatus.tsx";
import { clearLanguagePopovers } from "./popover.ts";
import { runtimeKey, statusStore } from "./store.ts";

beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
});

const PATH = file().path;

interface Pending {
  readonly method: string;
  readonly answer: (reply: { ok: true; value: unknown } | { ok: false; error: unknown }) => void;
}

const pending: Pending[] = [];

const restart = () => pending.find((p) => p.method === "languages.server.restart");

beforeEach(() => {
  pending.length = 0;
  statusStore.setState({
    files: { [fileKey(HOST, PATH)]: file() },
    runtimes: { [runtimeKey(HOST, "editor-ctx-1")]: running(runtimes.crashed()) },
    hosts: {},
  });

  const languages: LanguageApi = {
    // SAFETY: each request waits for the test, which answers it with its method's IPC shape.
    request: (method) => new Promise((answer) => void pending.push({ method, answer })) as never,
    subscribe: () => () => undefined,
  };

  // SAFETY: the pill reaches only `languages` on the bridge.
  standInBridge({ languages } as PolarisApi);
});

afterEach(() => {
  cleanup();
  clearLanguagePopovers();
  standInBridge(null);
  statusStore.setState({ files: {}, runtimes: {}, hosts: {} });
});

const screen = () => within(document.body);

const mount = () => {
  const store = createStore<AppState>(() => initialState);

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
      <LanguageStatus
        hostKey={HOST}
        workspaceId="ws-1"
        path={PATH}
        language="TypeScript"
        languageId="typescript"
      />
    </AppProvider>
  );
};

const pill = () => screen().getByRole("button", { name: /^Language:/ });

const close = () => fireEvent.keyDown(screen().getByTestId("language-popover"), { key: "Escape" });

const refused = {
  ok: false as const,
  error: { code: "LanguageError", message: "boom", reason: "server-failed", retryable: true },
};

describe("the language pill's popover across an action (05-8)", () => {
  test("a Restart that fails after the popover closed shows nothing on the next opening", async () => {
    mount();
    fireEvent.click(pill());
    fireEvent.click(screen().getByText("Restart TypeScript server"));
    close();
    expect(screen().queryByTestId("language-popover")).toBeNull();
    await act(async () => restart()?.answer(refused));
    fireEvent.click(pill());

    expect(screen().getByTestId("language-popover")).toBeTruthy();
    expect(screen().queryByRole("alert")).toBeNull();
  });

  test("a failure stays only under the state it was about", async () => {
    mount();
    fireEvent.click(pill());
    fireEvent.click(screen().getByText("Restart TypeScript server"));
    await act(async () => restart()?.answer(refused));
    expect(screen().getByRole("alert")).toBeTruthy();

    act(() =>
      statusStore.setState((s) => ({
        runtimes: { ...s.runtimes, [runtimeKey(HOST, "editor-ctx-1")]: running(runtimes.ready) },
      }))
    );

    expect(screen().getByTestId("language-popover").dataset.kind).not.toBe("crashed");
    expect(screen().queryByRole("alert")).toBeNull();
  });

  test("a pill that went away while open comes back closed, its running Restart still landing", async () => {
    mount();
    fireEvent.click(pill());
    fireEvent.click(screen().getByText("Restart TypeScript server"));
    cleanup();
    mount();

    expect(screen().queryByTestId("language-popover")).toBeNull();
    await act(async () => restart()?.answer(refused));
    fireEvent.click(pill());

    expect(screen().getByTestId("language-popover")).toBeTruthy();
    expect(screen().queryByRole("alert")).toBeNull();
  });
});
