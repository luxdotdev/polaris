import "../../../test/dom.testing.ts";
import type { Command } from "@polaris/protocol";
import { SessionId, TurnId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { resetLive } from "../../harness/live.ts";
import { connectModelGate } from "../../harness/sendGate.ts";
import { ForkDialog } from "./ForkDialog.tsx";
import { drained } from "../drain.testing.ts";

afterEach(() => {
  cleanup();
  resetLive();
  standInBridge(null);
  connectModelGate(null);
});

const row = (
  id: string,
  name: string,
  daybreak: "available" | "unavailable",
  isDefault: boolean
) => ({
  id,
  name,
  description: null,
  efforts: [],
  defaultEffort: null,
  isDefault,
  security: false,
  gate: null,
  daybreak,
});

let hosts = 0;

/** The Fork dialog on a Codex session running GPT-6-Sol with Daybreak, on a Host that takes it. */
const mount = async () => {
  hosts += 1;
  const hostKey = `fork-host-${hosts}`;
  const bridge = installFakeBridge();

  bridge.answerOk("harness.availability", {
    harnesses: [
      {
        harness: "codex",
        status: "ready",
        version: "0.177.1",
        minVersion: "0.100.0",
        signInKind: null,
        olderThanTested: null,
        detail: null,
        signInArgv: ["codex", "login"],
        permissionModes: ["supervised", "auto-edits", "auto"],
      },
    ],
    checkedAt: "2026-12-15T00:00:00.000Z",
  });
  bridge.answerOk("harness.models", {
    harness: "codex",
    models: [
      row("gpt-6-sol", "GPT-6-Sol", "available", true),
      row("gpt-6.3-astra", "GPT-6.3-Astra", "unavailable", false),
    ],
    switchesModel: true,
    backgroundsCommands: false,
    stopsSubagents: false,
    runsShellCommands: false,
    steersAttachments: false,
    access: { daybreak: "granted", cvp: "unknown" },
    fetchedAt: "2026-12-15T00:00:00.000Z",
  });
  bridge.answerOk("dispatch", { sequence: null });

  const view = hostView(hostKey);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [
      {
        ...view,
        status: {
          ...view.status,
          capabilities: ["harness.availability", "session.fork", "session.daybreak"],
        },
      },
    ],
  }));

  connectModelGate(store);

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
        <ForkDialog
          hostKey={hostKey}
          target={{
            sessionId: SessionId.make("s1"),
            turnId: TurnId.make("t1"),
            turnNumber: 2,
            harness: "codex",
            model: "gpt-6-sol",
            effort: null,
            daybreak: true,
          }}
          onClose={() => undefined}
        />
      </TooltipProvider>
    </AppProvider>
  );

  await act(async () => {
    await drained();
  });

  return { screen, bridge };
};

const chipLabel = (screen: Awaited<ReturnType<typeof mount>>["screen"]) =>
  screen.getByTestId("model-picker").getAttribute("aria-label") ?? "";

const forks = (bridge: Awaited<ReturnType<typeof mount>>["bridge"]) =>
  bridge
    .sent("dispatch")
    .flatMap(({ command }: { readonly command: Command }) =>
      Predicate.isTagged(command, "ForkSession") ? [command] : []
    );

test("the Fork's chip starts from the parent's Daybreak", async () => {
  const { screen } = await mount();

  expect(chipLabel(screen)).toContain("Daybreak on");
});

test("turning Daybreak off in the Fork's picker stays off and is sent as an explicit off", async () => {
  const { screen, bridge } = await mount();
  const chip = () => screen.getByTestId("model-picker");

  await act(async () => {
    fireEvent.click(chip());
    await drained();
  });
  act(() => {
    fireEvent.click(screen.getByTestId("daybreak-toggle"));
  });
  await act(async () => {
    fireEvent.click(chip());
    await drained();
  });

  expect(chipLabel(screen)).not.toContain("Daybreak on");

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Fork" }));
    await drained();
  });

  const [fork] = forks(bridge);

  expect(fork === undefined ? null : [fork.model, fork.daybreak]).toEqual(["gpt-6-sol", false]);
});
