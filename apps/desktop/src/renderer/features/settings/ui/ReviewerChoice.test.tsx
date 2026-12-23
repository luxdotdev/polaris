import "../../../test/dom.testing.ts";
import type { Capability } from "@polaris/protocol";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { Choice } from "../model/reviewer.ts";
import { ReviewerChoice } from "./ReviewerChoice.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

let hosts = 0;

const model = (id: string, name: string, daybreak: "available" | "unavailable") => ({
  id,
  name,
  description: null,
  efforts: ["medium", "high"],
  defaultEffort: "medium",
  isDefault: false,
  security: false,
  gate: null,
  daybreak,
});

const mount = async (
  value: Choice,
  {
    capabilities = ["session.daybreak", "session.daybreak-choices"],
    daybreak = true,
  }: { readonly capabilities?: ReadonlyArray<Capability>; readonly daybreak?: boolean } = {}
) => {
  hosts += 1;
  const hostKey = `choice-${hosts}`;

  installFakeBridge().answerOk("harness.models", {
    harness: "codex",
    models: [
      model("gpt-6-sol", "GPT-6-Sol", "available"),
      model("gpt-6.3-astra", "GPT-6.3-Astra", "unavailable"),
    ],
    switchesModel: true,
    backgroundsCommands: false,
    stopsSubagents: false,
    runsShellCommands: false,
    steersAttachments: false,
    access: { daybreak: "granted", cvp: "unknown" },
    fetchedAt: "2026-12-10T00:00:00.000Z",
  });

  const base = hostView(hostKey);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...base, status: { ...base.status, capabilities } }],
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const picked: Array<Choice | null> = [];

  render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <ReviewerChoice
        value={value}
        onChange={(next) => picked.push(next)}
        modelHost={() => hostKey}
        allowAuto={false}
        daybreak={daybreak}
      />
    </AppProvider>
  );
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));

  return picked;
};

const pick = async (label: string, option: string) => {
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("combobox", { name: label }), { key: "Enter" });
  });
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("option", { name: option }), { key: "Enter" });
  });
};

const sol: Choice = { harness: "codex", model: "gpt-6-sol", effort: "high" };

test("Daybreak turns on for a Model that takes it, and off again without a leftover field", async () => {
  const on = await mount(sol);
  await pick("Daybreak", "On");
  expect(on).toEqual([{ ...sol, daybreak: true }]);

  cleanup();

  const off = await mount({ ...sol, daybreak: true });
  await pick("Daybreak", "Off");
  expect(off).toEqual([sol]);
});

test("picking a Model that doesn't take Daybreak drops it", async () => {
  const picked = await mount({ ...sol, daybreak: true });
  await pick("Model", "GPT-6.3-Astra");
  expect(picked).toEqual([{ harness: "codex", model: "gpt-6.3-astra", effort: "high" }]);
});

test.each([
  ["a Model that doesn't take it", { ...sol, model: "gpt-6.3-astra" }, {}],
  ["a Daemon that would drop it", sol, { capabilities: ["session.daybreak"] as const }],
  ["a setting that can't carry it", sol, { daybreak: false }],
] as const)("%s offers no Daybreak", async (_name, value, options) => {
  await mount(value, options);
  expect(screen.getByRole("combobox", { name: "Model" })).not.toBeNull();
  expect(screen.queryByRole("combobox", { name: "Daybreak" })).toBeNull();
});
