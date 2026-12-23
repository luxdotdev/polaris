import "../../../../test/dom.testing.ts";
import { AppId, AppWindow, ComputerUseCall, SessionId, TurnItem } from "@polaris/protocol";
import { act, cleanup, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { PreviewFeedItem } from "../../../../../shared/computerUseContract.ts";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { hostView } from "../../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../../routes/navigation.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../../store/store.ts";
import { installFakeBridge } from "../../../../test/bridge.testing.ts";
import { wellAround } from "../../../../test/wells.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { completedItemView } from "../../model/items.ts";
import { groupItems } from "../../model/runs.ts";
import { LiveView } from "./LiveView.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const sessionId = SessionId.make("s-1");

const runningRun = () => {
  const [entry] = groupItems([
    completedItemView(
      TurnItem.cases.ToolCall.make({
        id: "call-1",
        name: "mcp__polaris_desktop__click",
        kind: "mcp",
        mcp: { server: "polaris_desktop", tool: "click" },
        computerUse: ComputerUseCall.make({
          app: { id: AppId.make("com.apple.iphonesimulator"), name: "Simulator" },
          window: null,
          headed: false,
        }),
        input: { ref: "@e4" },
        output: null,
        status: "running",
      })
    ),
  ]);

  if (entry?.kind !== "desktop") throw new Error("not a desktop run");

  return entry.run;
};

const mount = () => {
  const store = createStore<AppState>(() => ({ ...initialState, hosts: [hostView("studio")] }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <LiveView
        hostKey="studio"
        sessionId={sessionId}
        run={runningRun()}
        liveFooter="Driving the simulator"
      />
    </AppProvider>
  );
};

const shown = () => {
  const view = within(document.body).getByTestId("live-view");

  return {
    picture: view.dataset["picture"],
    kicker: within(view).getByTestId("live-view-kicker").textContent,
    text: view.textContent ?? "",
  };
};

test("a live run with no window yet claims neither LIVE, the live line nor a window title", async () => {
  const bridge = installFakeBridge();

  mount();
  const [feed] = bridge.feeds("computerUse.preview.watch");

  await act(async () => {
    feed?.listener.items([PreviewFeedItem.Idle({ reason: "no-window" })]);
  });

  const idle = shown();

  expect([idle.picture, idle.kicker]).toEqual(["NoFrame", "NO FRAME"]);
  expect(idle.text).toContain("No window yet");
  expect(idle.text).not.toContain("Driving the simulator");

  await act(async () => {
    feed?.listener.items([
      PreviewFeedItem.Frame({
        image: {
          bytes: new Uint8Array([1]),
          width: 1,
          height: 1,
          window: AppWindow.make({ id: "w1", title: "iPhone 17" }),
          capturedAt: new Date().toISOString(),
        },
      }),
    ]);
  });

  const live = shown();

  expect([live.picture, live.kicker]).toEqual(["Frame", "LIVE"]);
  expect(live.text).toContain("Driving the simulator");
  expect(live.text).toContain("iPhone 17");
});

test("the picture's well is flat: the popover around it has the outline (ENG-1316)", async () => {
  const bridge = installFakeBridge();

  mount();
  await act(async () => {
    bridge
      .feeds("computerUse.preview.watch")[0]
      ?.listener.items([PreviewFeedItem.Idle({ reason: "no-window" })]);
  });

  expect(wellAround(within(document.body).getByText(/No window yet/)).outlined).toBe(false);
});
