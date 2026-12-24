/** A Review file's Copy path writes a path under the Host's home out in full (ENG-1785). */
import "../../../test/dom.testing.ts";
// The app's own load order: the shell's slots before the features that read them.
import "../../../app/slots.tsx";
import { HostId, WorkspaceId } from "@polaris/protocol";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { EditorPlaceProvider } from "../../editor-links/index.ts";
import { ReviewFileMenu } from "./fileMenu.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

test.each([
  ["~/notes/a.md", "/home/ada/notes/a.md"],
  ["src/a.ts", "/code/repo/src/a.ts"],
])("Copy path of %s copies %s", async (path, copied) => {
  const bridge = installFakeBridge();
  const view = hostView("pi");

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [
      {
        ...view,
        status: {
          ...view.status,
          host: {
            hostId: HostId.make("h-pi"),
            hostname: "pi",
            platform: "linux-arm64",
            daemonVersion: "0.12.0",
            homeDir: "/home/ada",
            startedAt: "2026-12-01T00:00:00.000Z",
          },
        },
      },
    ],
  }));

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
      <EditorPlaceProvider
        value={{ hostKey: "pi", root: "/code/repo", workspaceId: WorkspaceId.make("repo") }}
      >
        <ReviewFileMenu path={path} deleted={false} viewed={false} onViewed={() => undefined}>
          <span>the file</span>
        </ReviewFileMenu>
      </EditorPlaceProvider>
    </AppProvider>
  );
  fireEvent.contextMenu(screen.getByText("the file"));
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy path" }));
  });

  expect(bridge.sent("clipboard.write").map((input) => input.text)).toEqual([copied]);
});
