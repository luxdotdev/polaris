import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { Capability, HarnessAvailability } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { createElement } from "react";
import { createStore } from "zustand/vanilla";
import type { Plain } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { polaris, standInBridge } from "../../bridge.ts";
import { harnessGroups, type ProbedHost } from "../model/harnesses.ts";
import { connectSettings, settingsStore } from "../store.ts";
import { HarnessesPage, installedSomewhere, readiness, signInKinds } from "./HarnessesPage.tsx";
import { drained } from "../../session/drain.testing.ts";

let disconnect: (() => void) | null = null;

afterEach(() => {
  disconnect?.();
  disconnect = null;
  cleanup();
  standInBridge(null);
  settingsStore.setState({ sessionDefaults: {} });
});

const availability = (
  harness: string,
  status: HarnessAvailability["status"],
  signInKind: string | null = null
): Plain<HarnessAvailability> => ({
  harness,
  status,
  version: status === "not-installed" ? null : "2.1.312",
  minVersion: "2.1.0",
  signInKind,
  olderThanTested: null,
  detail: null,
  signInArgv: status === "not-installed" ? null : [`/usr/local/bin/${harness}`, "login"],
  permissionModes: ["plan", "supervised", "auto-edits", "auto", "full-access"],
});

const reported = (
  hostKey: string,
  harnesses: ReadonlyArray<Plain<HarnessAvailability>>
): ProbedHost => ({
  hostKey,
  label: hostKey === "mac" ? "This Mac" : "Linux VM",
  probe: { kind: "reported", report: { harnesses, checkedAt: "2026-10-30T00:00:00Z" } },
});

const HOSTS = [
  reported("mac", [
    availability("claude", "ready", "Claude Max"),
    availability("codex", "ready", "ChatGPT Pro"),
  ]),
  reported("vm", [availability("claude", "needs-sign-in"), availability("codex", "ready")]),
];

const groups = harnessGroups(HOSTS);

test("the matrix counts ready cells across every harness and host, and who needs sign-in", () => {
  const cells = groups.length * HOSTS.length;

  expect(readiness(groups)).toBe(`3 of ${cells} ready · 1 needs sign-in`);
});

test("sign-in kinds are listed once each, or per harness for its card", () => {
  expect(signInKinds(HOSTS)).toEqual(["Claude Max", "ChatGPT Pro"]);
  expect(signInKinds(HOSTS, "codex")).toEqual(["ChatGPT Pro"]);
});

test("only harnesses on some host get a defaults card", () => {
  expect(groups.filter(installedSomewhere).map((g) => g.kind)).toEqual(["claude", "codex"]);
});

interface MountOptions {
  readonly capabilities?: ReadonlyArray<Capability>;
  /** Answers the test adds over the fixture's (a Models listing, saved defaults). */
  readonly prepare?: (fake: FakeBridge) => void;
}

const mount = async (
  harnesses: ReadonlyArray<Plain<HarnessAvailability>>,
  { capabilities = [], prepare }: MountOptions = {}
) => {
  const fake = installFakeBridge();
  const local = hostView("defaults-host");
  const away = hostView("offline-host", "offline");

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [
      {
        ...local,
        status: { ...local.status, capabilities: ["harness.availability", ...capabilities] },
      },
      away,
    ],
  }));

  fake.answerOk("harness.availability", { harnesses, checkedAt: "2026-10-30T00:00:00Z" });
  fake.refuse("harness.models", { code: "Unavailable", message: "No models from this fixture" });
  prepare?.(fake);

  const page = render(
    createElement(
      AppProvider,
      {
        value: {
          connection: {
            store,
            openSession: () => () => undefined,
            setDensity: () => undefined,
            setAppearance: () => undefined,
          },
          navigation: createNavigation({ app: store, storage: null }),
          commands: createCommandRegistry({ platform: "mac" }),
        },
      },
      createElement(HarnessesPage)
    ),
    { wrapper: TooltipProvider }
  );

  await act(async () => undefined);

  return { fake, page };
};

test.each([
  ["not-installed", "Install"],
  ["outdated", "Update"],
] as const)("Muse Code %s shows host setup text, not an action", async (status, verb) => {
  const { page } = await mount([availability("muse", status)]);
  const setup = within(page.getByRole("group", { name: "Harness setup" }));

  expect(setup.getByText("defaults-host").textContent).toBe("defaults-host");
  expect(setup.queryByText("offline-host")).toBeNull();
  expect(
    setup.queryByText(
      `${verb} Muse Code on this host with Meta's launcher at api.meta.ai/muse-launcher.sh.`
    )
  ).not.toBeNull();
  expect(page.queryByRole("button", { name: /open (muse code's )?setup guide/i })).toBeNull();
  expect(page.queryByRole("link", { name: /launcher|setup guide/i })).toBeNull();
});

test("unknown sign-in shows defaults but only opening Model requests a listing", async () => {
  const { fake, page } = await mount([
    availability("fx", "unknown"),
    availability("copilot", "needs-sign-in"),
  ]);

  const fx = within(page.getByLabelText("fx"));
  const copilot = within(page.getByLabelText("GitHub Copilot CLI"));

  expect(fx.queryByText("Defaults · defaults-host")).not.toBeNull();
  expect(fx.queryByText("Defaults · offline-host")).toBeNull();
  expect(copilot.queryByText("Defaults · defaults-host")).toBeNull();
  expect(fake.sent("harness.models")).toEqual([]);

  const modelPicker = fx.getByRole("combobox", { name: "Model" });

  await act(async () => {
    fireEvent.keyDown(modelPicker, { key: "ArrowDown" });
  });

  expect(fake.sent("harness.models")).toEqual([
    { hostKey: "defaults-host", harness: "fx", refresh: false },
  ]);
});

test("a saved retired Daybreak Blue default reads as GPT-6-Sol with Daybreak", async () => {
  const sol = {
    id: "gpt-6-sol",
    name: "GPT-6-Sol",
    description: null,
    efforts: ["low", "medium", "high"],
    defaultEffort: "medium",
    isDefault: true,
    security: false,
    gate: null,
    daybreak: "available" as const,
  };

  const { page } = await mount([availability("codex", "ready")], {
    capabilities: ["session.daybreak"],
    prepare: (fake) => {
      // Through the settings bridge, so one another file left connected can't answer instead.
      fake.refuse("settings.get", { code: "Unsupported", message: "not in this test" });
      fake.answerOk("settings.getSessionDefaults", {
        codex: { model: "gpt-daybreak-blue-latest", effort: null, permissionMode: "supervised" },
      });
      disconnect = connectSettings(polaris());
      fake.answerOk("harness.models", {
        harness: "codex",
        models: [sol],
        switchesModel: true,
        backgroundsCommands: false,
        stopsSubagents: false,
        runsShellCommands: false,
        steersAttachments: false,
        access: { daybreak: "granted", cvp: "unknown" },
        fetchedAt: "2026-12-15T00:00:00.000Z",
      });
    },
  });

  await act(async () => {
    await drained();
  });

  const codex = within(page.getByLabelText("Codex"));

  expect(codex.getByRole("combobox", { name: "Model" }).textContent).toBe(
    "GPT-6-Sol with Daybreak"
  );
});
