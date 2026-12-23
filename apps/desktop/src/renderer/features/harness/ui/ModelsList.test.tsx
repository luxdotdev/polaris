import "../../../test/dom.testing.ts";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { drained } from "../../session/drain.testing.ts";
import type { ModelData } from "../model/models.ts";
import { HarnessChip } from "./HarnessChip.tsx";
import { resetLive } from "../live.ts";

afterEach(() => {
  cleanup();
  resetLive();
  standInBridge(null);
});

type Listed = RequestOutput<"harness.models">;

const row = (id: string, name: string): ModelData => ({
  id,
  name,
  description: null,
  efforts: [],
  defaultEffort: null,
  isDefault: false,
  security: false,
  gate: null,
});

const listed = (models: ReadonlyArray<ModelData>): Result<Listed> => ({
  ok: true,
  value: {
    harness: "codex",
    models: [...models],
    switchesModel: true,
    backgroundsCommands: false,
    stopsSubagents: false,
    runsShellCommands: false,
    steersAttachments: false,
    access: { daybreak: "unknown", cvp: "unknown" },
    fetchedAt: "2026-12-11T00:00:00.000Z",
  },
});

const FAILED: Result<Listed> = { ok: false, error: { code: "Timeout", message: "No answer" } };

const SOL = [row("gpt-6.1-sol", "GPT-6.1-Sol")];

let hosts = 0;

/** The picker on a fresh Host, each `harness.models` ask answered by hand. */
const mount = async (blocked?: string) => {
  hosts += 1;
  const hostKey = `list-host-${hosts}`;
  const bridge = installFakeBridge();
  const asks: Array<(result: Result<Listed>) => void> = [];

  bridge.answer("harness.models", () => new Promise((resolve) => asks.push(resolve)));
  const store = createStore<AppState>(() => ({ ...initialState, hosts: [hostView(hostKey)] }));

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
        <HarnessChip
          hostKey={hostKey}
          harness="codex"
          model={null}
          effort={null}
          onModel={() => undefined}
          modelBlocked={blocked}
        />
      </TooltipProvider>
    </AppProvider>
  );

  await act(drained);

  const answer = async (result: Result<Listed>) => {
    await act(async () => {
      asks.at(-1)?.(result);
      await drained();
    });
  };

  const toggle = async () => {
    await act(async () => {
      fireEvent.click(screen.getByTestId("model-picker"));
      await drained();
    });
  };

  const refresh = async () => {
    await act(async () => {
      fireEvent.click(screen.getByTestId("refresh-models"));
      await drained();
    });
  };

  const card = () => screen.getByTestId("model-card").textContent ?? "";
  const options = () => screen.queryAllByTestId("model-option").length;

  return { asks, answer, toggle, refresh, card, options };
};

describe("The model picker's Models list (06-11)", () => {
  test("reopening the card after a failed listing asks again, without pressing Refresh", async () => {
    const picker = await mount();

    await picker.answer(FAILED);
    await picker.toggle();
    expect(picker.asks).toHaveLength(2);
    await picker.answer(FAILED);
    expect(picker.card()).toContain("No answer");
    await picker.toggle();
    await picker.toggle();
    expect(picker.asks).toHaveLength(3);
    await picker.answer(listed(SOL));
    expect(picker.options()).toBe(1);
    expect(picker.card()).not.toContain("No answer");
  });

  test("a refresh in flight says so, and the earlier error goes", async () => {
    const picker = await mount();

    await picker.answer(FAILED);
    await picker.toggle();
    // Opening asked again on its own: that ask fails too, so only Refresh is left asking.
    await picker.answer(FAILED);
    expect(picker.card()).toContain("No answer");
    await picker.refresh();
    expect(picker.card()).not.toContain("No answer");
    expect(picker.card()).toContain("Loading…");
  });

  test("a refresh of a listed Harness says it is refreshing while the list stays", async () => {
    const picker = await mount();

    await picker.answer(listed(SOL));
    await picker.toggle();
    await picker.refresh();
    expect(picker.options()).toBe(1);
    expect(picker.card()).toContain("Refreshing…");
  });

  test("a refresh that fails after a good answer keeps the list and says it couldn't refresh", async () => {
    const picker = await mount();

    await picker.answer(listed(SOL));
    await picker.toggle();
    await picker.refresh();
    await picker.answer(FAILED);
    expect(picker.options()).toBe(1);
    expect(picker.card()).toContain("Couldn't refresh");
  });

  test("a Harness that lists no Models says so", async () => {
    const picker = await mount();

    await picker.answer(listed([]));
    await picker.toggle();
    expect(picker.card()).toContain("No models listed");
    expect(document.querySelector('[role="radiogroup"][aria-label="Model"]')).toBeNull();
  });

  test("while a Turn blocks Model changes, only the reason shows: no loading line or error", async () => {
    const picker = await mount("Models can change once this Turn ends");

    await picker.toggle();
    expect(picker.card()).toContain("Models can change once this Turn ends");
    expect(picker.card()).not.toContain("Loading…");
    await picker.answer(FAILED);
    expect(picker.card()).not.toContain("No answer");
  });
});
