import "../../../test/dom.testing.ts";
import type { Capability, HarnessKind } from "@polaris/protocol";
import { dismissToast, TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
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
import type { AccessData } from "../model/security.ts";
import { MODEL_FILTER_KEY, reloadModelFilter } from "../securityFilter.ts";
import { AvailabilityCheck } from "../model/check.ts";
import { HarnessChip, type HarnessChipProps, NoHarnessChip } from "./HarnessChip.tsx";
import { resetLive } from "../live.ts";

beforeEach(() => {
  localStorage.removeItem(MODEL_FILTER_KEY);
  reloadModelFilter();
});

afterEach(() => {
  cleanup();

  // A refused send toasts, and Sonner keeps toasts across files.
  dismissToast();
  resetLive();
  standInBridge(null);
  localStorage.removeItem(MODEL_FILTER_KEY);
  reloadModelFilter();
});

const row = (id: string, name: string, patch: Partial<ModelData> = {}): ModelData => ({
  id,
  name,
  description: null,
  efforts: [],
  defaultEffort: null,
  isDefault: false,
  security: false,
  gate: null,
  ...patch,
});

const CLAUDE = [
  row("opus", "Opus 5.5", { security: true, isDefault: true }),
  row("claude-mythos-5-2", "Mythos 5.2", { security: true, gate: "mythos" }),
  row("haiku", "Haiku 4.5"),
];

const CODEX = [
  row("gpt-6.1-sol", "GPT-6.1-Sol", { isDefault: true }),
  row("gpt-daybreak-blue-latest", "Daybreak Blue", {
    security: true,
    gate: "daybreak",
    efforts: ["low", "medium", "high"],
  }),
];

let hosts = 0;

interface Mount {
  readonly harness: HarnessKind;
  readonly models: ReadonlyArray<ModelData>;
  readonly access: AccessData;
  readonly model: string | null;
  readonly fastAvailable?: boolean;
  readonly capabilities?: ReadonlyArray<Capability>;
  readonly daybreak?: boolean;
}

/** What a later render changes: the session's own values, a Turn, or a parent holding `open`. */
type Later = Partial<
  Pick<HarnessChipProps, "harness" | "effort" | "modelBlocked" | "open" | "withoutDaybreak">
> & {
  readonly onOpenChange?: (open: boolean) => void;
};

/** The picker on a fresh Host (the Models listing is cached per Host), its card open. */
const mount = async (
  { harness, models, access, model, fastAvailable = false, capabilities = [], daybreak }: Mount,
  first: Later = {}
) => {
  hosts += 1;
  const hostKey = `picker-host-${hosts}`;
  const bridge = installFakeBridge();
  const picked: ModelChoice[] = [];

  bridge.answerOk("harness.models", {
    harness,
    models: [...models],
    switchesModel: true,
    backgroundsCommands: false,
    stopsSubagents: false,
    runsShellCommands: false,
    steersAttachments: false,
    access,
    fetchedAt: "2026-12-04T00:00:00.000Z",
  });

  const view = hostView(hostKey);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, capabilities: [...capabilities] } }],
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });
  const commands = createCommandRegistry({ platform: "mac" });

  const tree = (later: Later) => (
    <AppProvider value={{ connection, navigation, commands }}>
      <TooltipProvider>
        <HarnessChip
          hostKey={hostKey}
          harness={harness}
          model={model}
          effort={null}
          fastAvailable={fastAvailable}
          daybreak={daybreak}
          onModel={(choice) => picked.push(choice)}
          {...later}
        />
      </TooltipProvider>
    </AppProvider>
  );

  const screen = render(tree(first));

  const rerender = (later: Later) => {
    act(() => {
      screen.rerender(tree(later));
    });
  };

  // Let the Models listing answer.
  await act(drained);

  return { screen, picked, bridge, rerender };
};

const open = (screen: Awaited<ReturnType<typeof mount>>["screen"]) => {
  act(() => {
    fireEvent.click(screen.getByTestId("model-picker"));
  });
};

const shownModels = (screen: Awaited<ReturnType<typeof mount>>["screen"]) =>
  screen.getAllByTestId("model-option").map((o) => o.textContent);

const CVP_GRANTED: AccessData = { daybreak: "unknown", cvp: "granted" };

const CVP_UNKNOWN: AccessData = { daybreak: "unknown", cvp: "unknown" };

test("the Security filter is remembered after the picker closes and the app restarts", async () => {
  const first = await mount({
    harness: "claude",
    models: CLAUDE,
    access: CVP_GRANTED,
    model: "opus",
  });

  open(first.screen);
  expect(shownModels(first.screen)).toHaveLength(3);
  act(() => {
    fireEvent.click(first.screen.getByRole("radio", { name: "Security" }));
  });
  expect(shownModels(first.screen).some((name) => name?.includes("Haiku"))).toBe(false);
  cleanup();

  reloadModelFilter();

  const next = await mount({
    harness: "claude",
    models: CLAUDE,
    access: CVP_GRANTED,
    model: "opus",
  });

  open(next.screen);
  expect(shownModels(next.screen)).toEqual([
    "Opus 5.5defaultCVP: Defense Access",
    "Mythos 5.2CVP: Defense Access",
  ]);
});

test("a Harness with no security Model offers no filter, and lists everything under Security", async () => {
  localStorage.setItem(MODEL_FILTER_KEY, "security");
  reloadModelFilter();
  const plain = CLAUDE.map((m) => ({ ...m, security: false }));

  const { screen } = await mount({
    harness: "claude",
    models: plain,
    access: CVP_GRANTED,
    model: null,
  });

  open(screen);
  expect(screen.queryByRole("group", { name: "Show models" })).toBeNull();
  expect(shownModels(screen)).toHaveLength(3);
});

test.each([
  ["CVP granted", CVP_GRANTED, "CVP"],
  ["CVP unknown", CVP_UNKNOWN, null],
])("the chip beside a security Model with %s", async (_, access, badge) => {
  const { screen } = await mount({ harness: "claude", models: CLAUDE, access, model: "opus" });
  const chip = screen.getByTestId("model-picker");

  expect(chip.querySelector("[data-testid=access-badge]")?.textContent ?? null).toBe(badge);
  open(screen);
  expect(screen.queryAllByText("CVP: Defense Access").length > 0).toBe(badge !== null);
});

test("Daybreak Blue without Daybreak says why and can't be picked", async () => {
  const { screen, picked } = await mount({
    harness: "codex",
    models: CODEX,
    access: { daybreak: "notGranted", cvp: "unknown" },
    model: "gpt-6.1-sol",
  });

  open(screen);
  const daybreak = screen.getByText("Daybreak Blue").closest("[data-testid=model-option]");

  expect(daybreak?.getAttribute("aria-disabled")).toBe("true");
  expect(daybreak?.textContent).toContain("Daybreak access isn't granted for this ChatGPT account");
  act(() => {
    if (daybreak !== null && daybreak !== undefined) fireEvent.click(daybreak);
  });
  // Clicking the chip again closes the card, which sends what it staged.
  open(screen);
  expect(screen.queryByTestId("model-card")).toBeNull();
  expect(picked).toEqual([]);
});

test("Daybreak Blue with Daybreak is badged and picked like any Model", async () => {
  const { screen, picked } = await mount({
    harness: "codex",
    models: CODEX,
    access: { daybreak: "granted", cvp: "unknown" },
    model: "gpt-6.1-sol",
  });

  open(screen);
  const daybreak = screen.getByText("Daybreak Blue").closest("button");

  expect(daybreak?.textContent).toContain("Daybreak access");
  act(() => {
    if (daybreak !== null && daybreak !== undefined) fireEvent.click(daybreak);
  });
  open(screen);
  expect(picked.map((p) => p.model)).toEqual(["gpt-daybreak-blue-latest"]);
});

test("a session already on Daybreak Blue without Daybreak can't send it again through effort", async () => {
  const { screen, picked } = await mount({
    harness: "codex",
    models: CODEX,
    access: { daybreak: "notGranted", cvp: "unknown" },
    model: "gpt-daybreak-blue-latest",
  });

  open(screen);
  // Its effort bar would stage { model: Daybreak Blue, effort } and send it on close.
  expect(screen.queryByTestId("effort-bar")).toBeNull();
  expect(shownModels(screen)).toContain(
    "Daybreak BlueDaybreak access isn't granted for this ChatGPT account"
  );
  open(screen);
  expect(picked).toEqual([]);
});

const DAYBREAK_GRANTED = {
  harness: "codex",
  models: [...CODEX],
  switchesModel: true,
  backgroundsCommands: false,
  stopsSubagents: false,
  runsShellCommands: false,
  steersAttachments: false,
  access: { daybreak: "granted", cvp: "unknown" },
  fetchedAt: "2026-12-04T00:00:00.000Z",
} as const;

test("a staged change isn't sent once the account turns out not to have the Model", async () => {
  const { screen, picked, bridge } = await mount({
    harness: "codex",
    models: CODEX,
    access: DAYBREAK_GRANTED.access,
    model: "gpt-daybreak-blue-latest",
  });

  open(screen);
  act(() => {
    fireEvent.keyDown(screen.getByRole("slider", { name: "Effort" }), { key: "ArrowRight" });
  });
  // Refreshing the Models finds Daybreak revoked while the change is staged.
  bridge.answerOk("harness.models", {
    ...DAYBREAK_GRANTED,
    access: { daybreak: "notGranted", cvp: "unknown" },
  });
  await act(async () => {
    fireEvent.click(screen.getByTestId("refresh-models"));
    await drained();
  });
  open(screen);
  expect(picked).toEqual([]);
});

test("a session on Daybreak Blue the catalog leaves out can't send it again through fast mode", async () => {
  const { screen, picked } = await mount({
    harness: "codex",
    models: CODEX.filter((m) => m.gate === null),
    access: { daybreak: "notGranted", cvp: "unknown" },
    model: "gpt-daybreak-blue-latest",
    fastAvailable: true,
  });

  open(screen);
  expect(screen.queryByTestId("fast-mode-toggle")).toBeNull();
  open(screen);
  expect(picked).toEqual([]);
});

const pick = (screen: Awaited<ReturnType<typeof mount>>["screen"], name: string) => {
  act(() => {
    const option = screen.getByText(name).closest("button");

    if (option !== null) fireEvent.click(option);
  });
};

const CLAUDE_OPEN = {
  harness: "claude",
  models: CLAUDE,
  access: CVP_GRANTED,
  model: "opus",
} as const;

test("an Escape that closes the card drops its picks", async () => {
  const { screen, picked } = await mount(CLAUDE_OPEN);

  open(screen);
  pick(screen, "Haiku 4.5");
  act(() => {
    fireEvent.keyDown(screen.getByTestId("model-card"), { key: "Escape" });
  });
  expect(screen.queryByTestId("model-card")).toBeNull();
  expect(picked).toEqual([]);
});

test("an Escape the card stays open through still stages, and the close sends (06-12)", async () => {
  const keepOpen = { open: true, onOpenChange: () => undefined };
  const { screen, picked, rerender } = await mount(CLAUDE_OPEN, keepOpen);

  act(() => {
    fireEvent.keyDown(screen.getByTestId("model-card"), { key: "Escape" });
  });
  expect(screen.queryByTestId("model-card")).not.toBeNull();
  pick(screen, "Haiku 4.5");
  rerender({ open: false });
  expect(picked.map((p) => p.model)).toEqual(["haiku"]);
});

test("a picked Model goes with the session's effort as it is at the close, not at the click", async () => {
  const { screen, picked, rerender } = await mount(
    { harness: "codex", models: CODEX, access: DAYBREAK_GRANTED.access, model: "gpt-6.1-sol" },
    { effort: "low" }
  );

  open(screen);
  pick(screen, "Daybreak Blue");
  rerender({ effort: "high" });
  open(screen);
  expect(picked).toEqual([
    { model: "gpt-daybreak-blue-latest", effort: "high", serviceTier: null },
  ]);
});

test("a Harness change under an open card drops the old Harness's picks", async () => {
  const { screen, picked, rerender } = await mount(CLAUDE_OPEN);

  open(screen);
  pick(screen, "Haiku 4.5");
  rerender({ harness: "codex" });
  open(screen);
  expect(picked).toEqual([]);
});

test("a Turn that starts while the card is open keeps its picks from being sent", async () => {
  const { screen, picked, rerender } = await mount(CLAUDE_OPEN);

  open(screen);
  pick(screen, "Haiku 4.5");
  rerender({ modelBlocked: "A Turn is running" });
  open(screen);
  expect(picked).toEqual([]);
});

test("the chip with no Harness says what the check knows, and 'none ready' only from a report", () => {
  const said = [
    AvailabilityCheck.Checking(),
    AvailabilityCheck.Reported(),
    AvailabilityCheck.CannotCheck(),
  ].map((check) => {
    const view = render(<NoHarnessChip check={check} />);
    const text = view.getByTestId("model-picker").textContent;

    view.unmount();

    return text;
  });

  expect(said).toEqual(["Checking harnesses…", "No harness ready", "Can't check harnesses"]);
});

const TAKES_DAYBREAK = [
  row("gpt-6-sol", "GPT-6-Sol", { isDefault: true, daybreak: "available" }),
  row("gpt-6.3-astra", "GPT-6.3-Astra", { daybreak: "unavailable" }),
];

const DAYBREAK: ReadonlyArray<Capability> = ["session.daybreak"];

const GRANTED: AccessData = { daybreak: "granted", cvp: "unknown" };

const toggle = (screen: Awaited<ReturnType<typeof mount>>["screen"]) => {
  const input = screen.getByTestId("daybreak-toggle");

  if (!(input instanceof HTMLInputElement)) throw new Error("the switch is a checkbox");

  return input;
};

test("Daybreak is a switch on a Model that takes it, and the pick carries it", async () => {
  const { screen, picked } = await mount({
    harness: "codex",
    models: TAKES_DAYBREAK,
    access: GRANTED,
    model: "gpt-6-sol",
    capabilities: DAYBREAK,
  });

  open(screen);
  expect(toggle(screen).disabled).toBe(false);
  expect(shownModels(screen)).toEqual(["GPT-6-SoldefaultDaybreak access", "GPT-6.3-Astra"]);
  act(() => {
    fireEvent.click(toggle(screen));
  });
  open(screen);
  expect(picked).toEqual([{ model: "gpt-6-sol", effort: null, serviceTier: null, daybreak: true }]);
});

test("a Model that doesn't take Daybreak shows no switch, and a switch to it turns it off", async () => {
  const { screen, picked } = await mount({
    harness: "codex",
    models: TAKES_DAYBREAK,
    access: GRANTED,
    model: "gpt-6-sol",
    capabilities: DAYBREAK,
    daybreak: true,
  });

  open(screen);
  expect(toggle(screen).checked).toBe(true);
  act(() => {
    fireEvent.click(screen.getByText("GPT-6.3-Astra"));
  });
  expect(screen.queryByTestId("daybreak-toggle")).toBeNull();
  open(screen);
  expect(picked.map((p) => [p.model, p.daybreak])).toEqual([["gpt-6.3-astra", false]]);
});

test("without Daybreak on the account the switch is off with the Daemon's words", async () => {
  const { screen } = await mount({
    harness: "codex",
    models: [row("gpt-6-sol", "GPT-6-Sol", { daybreak: "enrollmentRequired" })],
    access: { daybreak: "notGranted", cvp: "unknown" },
    model: "gpt-6-sol",
    capabilities: DAYBREAK,
  });

  open(screen);
  expect(toggle(screen).disabled).toBe(true);
  expect(screen.getByTestId("model-card").textContent).toContain(
    "Daybreak access isn't granted for this ChatGPT account"
  );
  expect(screen.queryByTestId("access-badge")).toBeNull();
});

test("a Daemon without session.daybreak is offered no switch and sent no Daybreak", async () => {
  const { screen, picked } = await mount({
    harness: "codex",
    models: TAKES_DAYBREAK,
    access: GRANTED,
    model: "gpt-6-sol",
  });

  open(screen);
  expect(screen.queryByTestId("daybreak-toggle")).toBeNull();
  act(() => {
    fireEvent.click(screen.getByText("GPT-6.3-Astra"));
  });
  open(screen);
  expect(picked).toEqual([{ model: "gpt-6.3-astra", effort: null, serviceTier: null }]);
});

test("the chip says Daybreak while the session runs with it", async () => {
  const { screen } = await mount({
    harness: "codex",
    models: TAKES_DAYBREAK,
    access: GRANTED,
    model: "gpt-6-sol",
    capabilities: DAYBREAK,
    daybreak: true,
  });

  const chip = screen.getByTestId("model-picker");

  expect(chip.getAttribute("aria-label")).toContain("Daybreak on");
  expect(chip.textContent).toContain("Daybreak");
});

test("the Security filter keeps a Model that takes Daybreak", async () => {
  const { screen } = await mount({
    harness: "codex",
    models: TAKES_DAYBREAK,
    access: GRANTED,
    model: "gpt-6-sol",
    capabilities: DAYBREAK,
  });

  open(screen);
  act(() => {
    fireEvent.click(screen.getByRole("radio", { name: "Security" }));
  });
  expect(shownModels(screen)).toEqual(["GPT-6-SoldefaultDaybreak access"]);
});

test("a session that lost Daybreak keeps it through a fast change, and can only turn it off", async () => {
  const { screen, picked } = await mount({
    harness: "codex",
    models: [row("gpt-6-sol", "GPT-6-Sol", { isDefault: true, daybreak: "enrollmentRequired" })],
    access: { daybreak: "notGranted", cvp: "unknown" },
    model: "gpt-6-sol",
    capabilities: DAYBREAK,
    daybreak: true,
    fastAvailable: true,
  });

  open(screen);
  expect([toggle(screen).checked, toggle(screen).disabled]).toEqual([true, false]);
  // Fast mode still changes, but never by sending the session off Daybreak behind the user's back.
  act(() => {
    fireEvent.click(screen.getByTestId("fast-mode-toggle"));
  });
  open(screen);
  expect(picked).toEqual([]);
  open(screen);
  act(() => {
    fireEvent.click(toggle(screen));
  });
  open(screen);
  expect(picked).toEqual([
    { model: "gpt-6-sol", effort: null, serviceTier: null, daybreak: false },
  ]);
});

test("a surface that can't carry Daybreak shows no switch or access badge, and sends none", async () => {
  const { screen, picked } = await mount(
    {
      harness: "codex",
      models: TAKES_DAYBREAK,
      access: GRANTED,
      model: "gpt-6-sol",
      capabilities: DAYBREAK,
    },
    { withoutDaybreak: true }
  );

  open(screen);
  expect(screen.queryByTestId("daybreak-toggle")).toBeNull();
  expect(screen.queryByText("Daybreak access")).toBeNull();
  act(() => {
    fireEvent.click(screen.getByText("GPT-6.3-Astra"));
  });
  open(screen);
  expect(picked).toEqual([{ model: "gpt-6.3-astra", effort: null, serviceTier: null }]);
});
