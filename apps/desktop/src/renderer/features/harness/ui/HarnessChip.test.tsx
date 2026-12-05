import "../../../test/dom.testing.ts";
import type { HarnessKind } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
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
import type { ModelChoice, ModelData } from "../model/models.ts";
import type { HarnessOption } from "../model/options.ts";
import type { AccessData } from "../model/security.ts";
import { MODEL_FILTER_KEY, reloadModelFilter } from "../securityFilter.ts";
import { HarnessChip } from "./HarnessChip.tsx";

beforeEach(() => {
  localStorage.removeItem(MODEL_FILTER_KEY);
  reloadModelFilter();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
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
  /** Mounts the Harness switch with these Harnesses ready on the Host. */
  readonly switchable?: {
    readonly ready: ReadonlyArray<HarnessKind>;
    readonly can?: ((option: HarnessOption) => boolean) | undefined;
  };
}

const ready = (harness: HarnessKind) => ({
  harness,
  status: "ready" as const,
  version: "1.5.21",
  minVersion: "1.0.0",
  signInKind: null,
  olderThanTested: null,
  detail: null,
  signInArgv: null,
  permissionModes: ["supervised" as const],
});

/** The picker on a fresh Host (the Models listing is cached per Host), its card open. */
const mount = async ({
  harness,
  models,
  access,
  model,
  fastAvailable = false,
  switchable,
}: Mount) => {
  hosts += 1;
  const hostKey = `picker-host-${hosts}`;
  const bridge = installFakeBridge();
  const picked: ModelChoice[] = [];

  bridge.answerOk("harness.models", {
    harness,
    models: [...models],
    switchesModel: true,
    backgroundsCommands: false,
    runsShellCommands: false,
    steersAttachments: false,
    access,
    fetchedAt: "2026-12-04T00:00:00.000Z",
  });

  if (switchable !== undefined)
    bridge.answerOk("harness.availability", {
      harnesses: switchable.ready.map(ready),
      checkedAt: "2026-12-04T00:00:00.000Z",
    });

  const view = hostView(hostKey);
  const capabilities = switchable === undefined ? [] : (["harness.availability"] as const);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, capabilities } }],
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
        <HarnessChip
          hostKey={hostKey}
          harness={harness}
          model={model}
          effort={null}
          fastAvailable={fastAvailable}
          onModel={(choice) => picked.push(choice)}
          {...(switchable === undefined
            ? {}
            : {
                harnesses: {
                  onPick: () => undefined,
                  verb: (o: HarnessOption) => `Use ${o.name}`,
                  can: switchable.can,
                },
              })}
        />
      </TooltipProvider>
    </AppProvider>
  );

  // Let the Models listing answer.
  await act(async () => {
    await Bun.sleep(5);
  });

  return { screen, picked, bridge };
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
    await Bun.sleep(5);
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

test("a surface that runs only some Harnesses lists only those in its switch (ENG-1159)", async () => {
  const shownHarnesses = async (can?: (option: HarnessOption) => boolean) => {
    const { screen } = await mount({
      harness: "claude",
      models: CLAUDE,
      access: CVP_UNKNOWN,
      model: "opus",
      switchable: { ready: ["claude", "codex", "antigravity"], can },
    });

    open(screen);
    // happy-dom lays nothing out, so all but the current one wait under More.
    const more = screen.queryByLabelText(/^More harnesses: /)?.getAttribute("aria-label") ?? "";

    cleanup();

    return more;
  };

  expect(await shownHarnesses()).toBe("More harnesses: Codex, Antigravity CLI");
  expect(await shownHarnesses((o) => o.kind !== "antigravity")).toBe("More harnesses: Codex");
});
