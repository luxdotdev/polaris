import "../../../test/dom.testing.ts";
import { combinations } from "@polaris/view-state/testing";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { Capability } from "@polaris/protocol";
import type { HostView } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { polaris, standInBridge } from "../../bridge.ts";
import { createOnboarding, OnboardingProvider } from "../../onboarding/index.ts";
import type { AvailabilityReport } from "../../harness/model/options.ts";
import { HostStage } from "./HostStage.tsx";
import { resetLive } from "../../harness/live.ts";

afterEach(() => {
  cleanup();
  resetLive();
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

interface Extra {
  /** Its `harness.availability` answer; the Host is asked only with the capability. */
  readonly report?: AvailabilityReport;
  /** The new-session page waits on this Host's home becoming a Workspace. */
  readonly starting?: boolean;
}

const mount = async (host: HostView, { report, starting = false }: Extra = {}) => {
  const fake = installFakeBridge();

  fake.refuse("settings.get", { code: "Unsupported", message: "not in this test" });
  fake.refuse("onboarding.found", { code: "Unsupported", message: "not in this test" });
  fake.answer("harness.models", () => new Promise(() => undefined));

  if (report === undefined) fake.answer("harness.availability", () => new Promise(() => undefined));
  else fake.answerOk("harness.availability", report);
  const store = createStore<AppState>(() => ({ ...initialState, hosts: [host] }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });

  if (starting)
    navigation.store.setState({ pane: "new-session", hostKey: host.key, workspaceId: null });

  const screen = render(
    <AppProvider
      value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
    >
      <OnboardingProvider value={createOnboarding({ api: polaris(), store })}>
        <HostStage hostKey={host.key} />
      </OnboardingProvider>
    </AppProvider>
  );

  // Lands the answers already given; the rest never come.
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

const live = (capabilities: ReadonlyArray<Capability>): HostView => {
  const host = hostIn({ state: "connected", info: true });

  return { ...host, status: { ...host.status, capabilities: [...capabilities] } };
};

const CODEX_READY: AvailabilityReport = {
  checkedAt: "2026-12-11T00:00:00.000Z",
  harnesses: [
    {
      harness: "codex",
      status: "ready",
      version: "0.52.0",
      minVersion: "0.40.0",
      olderThanTested: null,
      detail: null,
      signInArgv: null,
      signInKind: null,
      permissionModes: ["supervised"],
    },
  ],
};

describe("The setup card's start row on a live Host (06-6)", () => {
  test("a Daemon that can't report its Harnesses never says none is ready", async () => {
    const screen = await mount(live(["harness.codex"]));

    expect(screen.queryByText(/No harness is ready/)).toBeNull();
    expect(screen.queryByText("Polaris on Studio can't check its harnesses")).not.toBeNull();
  });

  test("a report names the ready Harnesses", async () => {
    const screen = await mount(live(["harness.codex", "harness.availability"]), {
      report: CODEX_READY,
    });

    expect(await screen.findByText("Codex 0.52.0 is ready on Studio")).toBeTruthy();
  });

  test("while the new-session page waits on it, Start session says it is starting", async () => {
    const screen = await mount(live(["harness.codex"]), { starting: true });
    const start = screen.getByTestId("setup-start-session");

    expect([start.textContent, start.hasAttribute("disabled")]).toEqual(["Starting…", true]);
  });
});
