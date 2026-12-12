import "../../../../test/dom.testing.ts";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import type { HostView } from "../../../../../shared/api.ts";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { hostView } from "../../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../../routes/navigation.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import type { DiffTarget } from "../model/target.ts";
import { forgetDiffReads, useDiff } from "./useDiff.ts";

const HOST = "diff-host";

const target = (): DiffTarget => ({
  hostKey: HOST,
  workspaceId: "w",
  toplevel: "/repo",
  path: "/repo/a.ts",
  repoPath: "a.ts",
  origRepoPath: null,
  side: "unstaged",
  git: "modified",
});

const content = (text: string) => ({
  content: { kind: "text" as const, text },
  size: text.length,
  mimeType: "text/plain",
});

const Probe = ({ of }: { readonly of: DiffTarget }) => {
  const state = useDiff(of, false);

  return <p data-testid="kind">{state.kind}</p>;
};

const mount = (state: HostView["status"]["state"]) => {
  const store = createStore<AppState>(() => ({ ...initialState, hosts: [hostView(HOST, state)] }));

  const tree = (of: DiffTarget) => (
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
      <Probe of={of} />
    </AppProvider>
  );

  const view = render(tree(target()));

  return {
    view,
    kind: () => view.getByTestId("kind").textContent,
    rerender: () => view.rerender(tree(target())),
    host: (next: HostView["status"]["state"]) =>
      act(() => store.setState({ hosts: [hostView(HOST, next)] })),
  };
};

const answerSides = (bridge: FakeBridge) => {
  bridge.answerOk("git.show", content("one\n"));
  bridge.answerOk("files.read", content("two\n"));
};

afterEach(() => {
  cleanup();
  standInBridge(null);
  forgetDiffReads();
});

describe("a diff tab's body (04-9)", () => {
  test("opened while the Host is away, it says the Host is away, not that it is reading", async () => {
    installFakeBridge();
    const tab = mount("reconnecting");

    await act(async () => {});

    expect(tab.kind()).toBe("away");
  });

  test("a diff read before keeps showing when the tab comes back with the Host away", async () => {
    answerSides(installFakeBridge());
    const first = mount("connected");

    await waitFor(() => expect(first.kind()).toBe("ready"));
    first.view.unmount();

    const again = mount("offline");

    await act(async () => {});

    expect(again.kind()).toBe("ready");
  });

  test("a reread that fails keeps the diff on screen", async () => {
    const bridge = installFakeBridge();
    answerSides(bridge);
    const tab = mount("connected");

    await waitFor(() => expect(tab.kind()).toBe("ready"));
    bridge.refuse("files.read", { code: "FileError", message: "link dropped" });
    tab.rerender();
    await waitFor(() => expect(bridge.sent("files.read").length).toBe(2));
    await act(async () => {});

    expect(tab.kind()).toBe("ready");
  });

  test("a read that failed gives way to away when the Host drops, and reads again when it's back", async () => {
    const bridge = installFakeBridge();
    bridge.refuse("files.read", { code: "FileError", message: "busy" });
    bridge.answerOk("git.show", content("one\n"));
    const tab = mount("connected");

    await waitFor(() => expect(tab.kind()).toBe("error"));
    tab.host("reconnecting");
    expect(tab.kind()).toBe("away");

    // The reread is held: while it's out the tab says it's reading, not the old failure.
    let release: () => void = () => undefined;
    bridge.answer(
      "files.read",
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true, value: content("two\n") });
        })
    );
    tab.host("connected");
    expect(tab.kind()).toBe("loading");

    await act(async () => release());
    await waitFor(() => expect(tab.kind()).toBe("ready"));
  });

  test("a first read in flight says it's reading", async () => {
    const bridge = installFakeBridge();
    bridge.answerOk("git.show", content("one\n"));
    let release: () => void = () => undefined;
    bridge.answer(
      "files.read",
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true, value: content("two\n") });
        })
    );
    const tab = mount("connected");

    await act(async () => {});
    expect(tab.kind()).toBe("loading");

    await act(async () => release());
    await waitFor(() => expect(tab.kind()).toBe("ready"));
  });
});
