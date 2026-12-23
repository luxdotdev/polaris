import "../../../test/dom.testing.ts";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { useStartChoices } from "./NewSessionPage.tsx";
import { drained } from "../drain.testing.ts";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

test("a pick made on one Host isn't carried to another the page switches to", async () => {
  const bridge = installFakeBridge();

  bridge.refuse("harness.availability", { code: "Unsupported", message: "not in this test" });
  bridge.refuse("harness.models", { code: "Unsupported", message: "not in this test" });
  bridge.answerOk("settings.getSessionDefaults", {});

  const daybreakHost = hostView("host-sol");
  const olderHost = hostView("host-terra");

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [
      {
        ...daybreakHost,
        status: { ...daybreakHost.status, capabilities: ["session.daybreak"] },
      },
      olderHost,
    ],
    hostModels: {
      "host-sol": hostModel([{ id: "app" }]),
      "host-terra": hostModel([{ id: "app" }]),
    },
  }));

  const wrapper = ({ children }: { readonly children: ReactNode }) => (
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
      <TooltipProvider>{children}</TooltipProvider>
    </AppProvider>
  );

  const hook = renderHook(({ hostKey }) => useStartChoices(hostKey), {
    wrapper,
    initialProps: { hostKey: "host-sol" },
  });

  const pick = { model: "gpt-6-sol", effort: "high", serviceTier: null, daybreak: true };

  act(() => {
    hook.result.current.setModels({ codex: pick });
  });
  expect(hook.result.current.models.codex).toEqual(pick);

  hook.rerender({ hostKey: "host-terra" });
  expect(hook.result.current.models.codex).toBeUndefined();

  await act(async () => {
    await drained();
  });
});
