import "../../../test/dom.testing.ts";
import type { HarnessKind } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { drained } from "../../session/drain.testing.ts";
import type { ModelChoice, ModelData } from "../model/models.ts";
import type { AvailabilityReport } from "../model/options.ts";
import { HarnessChip } from "./HarnessChip.tsx";
import { resetLive } from "../live.ts";

afterEach(() => {
  cleanup();
  resetLive();
  standInBridge(null);
});

const row = (id: string, name: string, efforts: ReadonlyArray<string> = []): ModelData => ({
  id,
  name,
  description: null,
  efforts: [...efforts],
  defaultEffort: efforts[0] ?? null,
  isDefault: false,
  security: false,
  gate: null,
});

const MODELS = new Map<string, ReadonlyArray<ModelData>>([
  ["claude", [row("opus", "Opus 5.5"), row("haiku", "Haiku 4.5")]],
  [
    "codex",
    [
      row("gpt-6.1-sol", "GPT-6.1-Sol", ["low", "medium", "high"]),
      row("gpt-6.1-luna", "GPT-6.1-Luna", ["low", "medium", "high"]),
    ],
  ],
]);

const probe = (harness: HarnessKind) => ({
  harness,
  status: "ready" as const,
  version: "1.0.0",
  minVersion: "1.0.0",
  olderThanTested: null,
  detail: null,
  signInArgv: null,
  signInKind: null,
  permissionModes: ["supervised" as const],
});

const REPORT: AvailabilityReport = {
  checkedAt: "2026-12-11T00:00:00.000Z",
  harnesses: [probe("claude"), probe("codex")],
};

interface Sent {
  readonly harness: HarnessKind;
  readonly choice: ModelChoice;
}

let hosts = 0;

/** A parent as the new-session page is: it keys the chip by Harness and holds `open`. */
const mount = async (first: HarnessKind, model: string | null = null) => {
  hosts += 1;
  const hostKey = `staging-host-${hosts}`;
  const bridge = installFakeBridge();
  const sent: Sent[] = [];
  const parent = createStore(() => ({ open: false, model }));

  bridge.answer("harness.models", ({ harness }) => ({
    ok: true,
    value: {
      harness,
      models: [...(MODELS.get(harness) ?? [])],
      switchesModel: true,
      backgroundsCommands: false,
      stopsSubagents: false,
      runsShellCommands: false,
      steersAttachments: false,
      access: { daybreak: "unknown", cvp: "unknown" },
      fetchedAt: "2026-12-11T00:00:00.000Z",
    },
  }));
  bridge.answerOk("harness.availability", REPORT);
  const base = hostView(hostKey);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [
      {
        ...base,
        status: {
          ...base.status,
          capabilities: ["harness.availability", "harness.claude", "harness.codex"],
        },
      },
    ],
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const Parent = () => {
    const [harness, setHarness] = useState<HarnessKind>(first);
    const { open, model: current } = useStore(parent);

    return (
      <HarnessChip
        key={harness}
        hostKey={hostKey}
        harness={harness}
        model={current}
        effort={null}
        onModel={(choice) => sent.push({ harness, choice })}
        open={open}
        onOpenChange={(next) => parent.setState({ open: next })}
        harnesses={{ onPick: (o) => setHarness(o.kind), verb: (o) => o.name }}
      />
    );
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
        <Parent />
      </TooltipProvider>
    </AppProvider>
  );

  const settle = async (run: () => void) => {
    await act(async () => {
      run();
      await drained();
    });
  };

  await settle(() => undefined);

  const pick = (name: string) =>
    settle(() => {
      const option = screen.getByText(name).closest("[data-testid=model-option]");

      if (option !== null) fireEvent.click(option);
    });

  /** The header's switch: a segment, or under More when the header has no room measured. */
  const switchTo = async (kind: HarnessKind) => {
    const segment = screen.queryByTestId(`pick-harness-${kind}`);

    if (segment === null)
      await settle(() =>
        fireEvent.pointerDown(screen.getByTestId("more-harnesses"), { button: 0, ctrlKey: false })
      );
    await settle(() => fireEvent.click(screen.getByTestId(`pick-harness-${kind}`)));
  };

  const control = {
    setOpen: (open: boolean) => parent.setState({ open }),
    setModel: (next: string) => parent.setState({ model: next }),
  };

  return { screen, sent, control, settle, pick, switchTo };
};

describe("The model picker's staged picks (06-12)", () => {
  test("a pick staged before switching Harness from the header is sent for its Harness", async () => {
    const { screen, sent, settle, pick, switchTo } = await mount("codex");

    await settle(() => fireEvent.click(screen.getByTestId("model-picker")));
    await pick("GPT-6.1-Luna");
    await switchTo("claude");

    expect(sent.map((s) => [s.harness, s.choice.model])).toEqual([["codex", "gpt-6.1-luna"]]);
    // The card stays open on the new Harness, with nothing staged for it.
    expect(screen.queryByTestId("model-card")).not.toBeNull();
    await settle(() => fireEvent.click(screen.getByTestId("model-picker")));
    expect(sent).toHaveLength(1);
  });

  test("a parent that closes the card itself still sends what was staged, once", async () => {
    const { sent, control, settle, pick } = await mount("codex");

    await settle(() => control.setOpen(true));
    await pick("GPT-6.1-Luna");
    await settle(() => control.setOpen(false));
    expect(sent.map((s) => s.choice.model)).toEqual(["gpt-6.1-luna"]);

    // Reopened, the earlier pick is gone: closing again sends nothing.
    await settle(() => control.setOpen(true));
    await settle(() => control.setOpen(false));
    expect(sent).toHaveLength(1);
  });

  test("Escape drops what was staged", async () => {
    const { screen, sent, settle, pick } = await mount("codex");

    await settle(() => fireEvent.click(screen.getByTestId("model-picker")));
    await pick("GPT-6.1-Luna");
    await settle(() => fireEvent.keyDown(screen.getByTestId("model-card"), { key: "Escape" }));
    expect(screen.queryByTestId("model-card")).toBeNull();
    expect(sent).toEqual([]);
  });

  test("an effort staged while the session's Model changes is sent with the new Model", async () => {
    const { screen, sent, control, settle } = await mount("codex", "gpt-6.1-sol");

    await settle(() => fireEvent.click(screen.getByTestId("model-picker")));
    await settle(() =>
      fireEvent.keyDown(screen.getByRole("slider", { name: "Effort" }), { key: "ArrowRight" })
    );
    await settle(() => control.setModel("gpt-6.1-luna"));
    await settle(() => fireEvent.click(screen.getByTestId("model-picker")));

    expect(sent.map((s) => s.choice.model)).toEqual(["gpt-6.1-luna"]);
  });
});
