import "../../../test/dom.testing.ts";
import { combinations } from "@polaris/view-state/testing";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { polaris, standInBridge } from "../../bridge.ts";
import { createOnboarding, OnboardingProvider } from "../../onboarding/index.ts";
import { HostStage } from "./HostStage.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

interface Case {
  readonly state: HostView["status"]["state"];
  readonly info: boolean;
}

const hostIn = ({ state, info }: Case): HostView => {
  const base = hostView("studio", state);

  return {
    ...base,
    label: "Studio",
    status: {
      ...base.status,
      // SAFETY: the setup card reads only whether HostInfo is there, and its home directory.
      host: info ? ({ homeDir: "/Users/ada" } as NonNullable<HostView["status"]["host"]>) : null,
    },
  };
};

const mount = async (host: HostView) => {
  const fake = installFakeBridge();

  fake.refuse("settings.get", { code: "Unsupported", message: "not in this test" });
  fake.refuse("onboarding.found", { code: "Unsupported", message: "not in this test" });
  const store = createStore<AppState>(() => ({ ...initialState, hosts: [host] }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const screen = render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <OnboardingProvider value={createOnboarding({ api: polaris(), store })}>
        <HostStage hostKey={host.key} />
      </OnboardingProvider>
    </AppProvider>
  );

  await act(async () => undefined);

  return screen;
};

const CASES = combinations({
  state: ["connected", "reconnecting", "offline", "needs-attention"],
  info: [false, true],
});

describe("The setup card's rows on a Host with no Workspaces (06-6)", () => {
  test.each(CASES.map((c) => [`${c.state}, HostInfo ${c.info ? "kept" : "missing"}`, c] as const))(
    "%s: both rows are live exactly when the Host is browsable, and the caption agrees",
    async (_, input) => {
      const screen = await mount(hostIn(input));
      const usable = input.state === "connected" && input.info;
      const choose = screen.getByRole("button", { name: /Choose folder/ });
      const start = screen.queryByTestId("setup-start-session");

      expect(choose.hasAttribute("disabled")).toBe(!usable);
      expect(start !== null).toBe(usable);
      expect(screen.queryByText("Needs a connected host") !== null).toBe(!usable);
      expect(screen.queryByText("Once Studio is connected") !== null).toBe(!usable);
    }
  );
});
