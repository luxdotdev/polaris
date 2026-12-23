import "../../../test/dom.testing.ts";
import type { Capability } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { drained } from "../../session/drain.testing.ts";
import { useAvailability, resetLive } from "../live.ts";
import type { AvailabilityReport } from "../model/options.ts";
import { HarnessChoiceRow } from "./HarnessCards.tsx";

afterEach(() => {
  cleanup();
  resetLive();
  standInBridge(null);
});

let hosts = 0;

const DRIVERS: ReadonlyArray<Capability> = ["harness.claude", "harness.codex"];

const NOT_SIGNED_IN: AvailabilityReport = {
  checkedAt: "2026-12-11T00:00:00.000Z",
  harnesses: [
    {
      harness: "claude",
      status: "needs-sign-in",
      version: "2.1.4",
      minVersion: "2.0.0",
      olderThanTested: null,
      detail: "Not signed in",
      signInArgv: ["claude", "login"],
      signInKind: null,
      permissionModes: ["supervised"],
    },
  ],
};

/** The row as the new-session page mounts it, reading the Host's availability as it does. */
const Row = ({ hostKey }: { readonly hostKey: string }) => {
  const { options } = useAvailability(hostKey);

  return (
    <HarnessChoiceRow
      hostKey={hostKey}
      options={options}
      picked={{}}
      value={null}
      onChange={() => undefined}
      canFork={false}
      onSignIn={() => undefined}
      lastUsed={new Map()}
    />
  );
};

const mount = async (
  state: HostView["status"]["state"],
  capabilities: ReadonlyArray<Capability>,
  report: AvailabilityReport | null
) => {
  hosts += 1;
  const hostKey = `cards-host-${hosts}`;
  const bridge = installFakeBridge();

  if (report !== null) bridge.answerOk("harness.availability", report);
  else bridge.answer("harness.availability", () => new Promise(() => undefined));
  bridge.answer("harness.models", () => new Promise(() => undefined));
  const base = hostView(hostKey, state);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...base, status: { ...base.status, capabilities: [...capabilities] } }],
  }));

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
      <TooltipProvider>
        <Row hostKey={hostKey} />
      </TooltipProvider>
    </AppProvider>
  );

  await act(drained);

  return { screen, bridge };
};

describe("The new-session Harness cards and 'No harness is ready' (06-13)", () => {
  test("a Daemon that can't report availability offers its drivers, and never says none is ready", async () => {
    const { screen } = await mount("connected", DRIVERS, null);

    expect(screen.getAllByRole("radio").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("harness-not-ready")).toBeNull();
    expect(screen.queryByTestId("other-harnesses")).not.toBeNull();
  });

  test("a Host that isn't connected never says none is ready on it", async () => {
    const { screen } = await mount("reconnecting", [...DRIVERS, "harness.availability"], null);

    expect(screen.queryByTestId("harness-not-ready")).toBeNull();
  });

  test("while the first report is out, the panel waits", async () => {
    const { screen } = await mount("connected", [...DRIVERS, "harness.availability"], null);

    expect(screen.queryByTestId("harness-not-ready")).toBeNull();
  });

  test("a report with none ready shows the panel, with Check again", async () => {
    const { screen } = await mount(
      "connected",
      [...DRIVERS, "harness.availability"],
      NOT_SIGNED_IN
    );

    expect(screen.queryByTestId("harness-not-ready")).not.toBeNull();
    expect(screen.queryByTestId("availability-refresh")).not.toBeNull();
  });

  test("a Daemon that can't report: Other harnesses lists its drivers, with no Check again", async () => {
    const { screen } = await mount("connected", DRIVERS, null);

    await act(async () => {
      fireEvent.click(screen.getByTestId("other-harnesses"));
      await drained();
    });
    expect(screen.queryByTestId("availability-refresh")).toBeNull();
    expect(screen.getByTestId("availability-cannot-check").textContent).toContain(
      "can't check its harnesses"
    );
  });

  test("a Check again that fails says why, where it was asked", async () => {
    const { screen, bridge } = await mount(
      "connected",
      [...DRIVERS, "harness.availability"],
      NOT_SIGNED_IN
    );

    bridge.refuse("harness.availability", { code: "Timeout", message: "No answer from the host" });
    await act(async () => {
      fireEvent.click(screen.getByTestId("availability-refresh"));
      await drained();
    });
    expect(screen.getByRole("alert").textContent).toContain("No answer from the host");
  });
});
