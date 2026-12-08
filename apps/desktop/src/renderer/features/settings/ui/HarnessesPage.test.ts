import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { HarnessAvailability } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { createElement } from "react";
import { createStore } from "zustand/vanilla";
import type { Plain } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { harnessGroups, type ProbedHost } from "../model/harnesses.ts";
import { HarnessesPage, installedSomewhere, readiness, signInKinds } from "./HarnessesPage.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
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

test("unknown sign-in shows defaults but only opening Model requests a listing", async () => {
  const fake = installFakeBridge();
  const local = hostView("defaults-host");
  const away = hostView("offline-host", "offline");

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [
      { ...local, status: { ...local.status, capabilities: ["harness.availability"] } },
      away,
    ],
  }));

  fake.answerOk("harness.availability", {
    harnesses: [availability("fx", "unknown"), availability("copilot", "needs-sign-in")],
    checkedAt: "2026-10-30T00:00:00Z",
  });
  fake.refuse("harness.models", { code: "Unavailable", message: "No models from this fixture" });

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

  const fx = within(page.getByLabelText("fx"));
  const copilot = within(page.getByLabelText("GitHub Copilot CLI"));

  expect(fx.queryByText("New sessions on defaults-host start with")).not.toBeNull();
  expect(fx.queryByText("New sessions on offline-host start with")).toBeNull();
  expect(copilot.queryByText("New sessions on defaults-host start with")).toBeNull();
  expect(fake.sent("harness.models")).toEqual([]);

  const modelPicker = fx.getByRole("combobox", { name: "Model" });

  await act(async () => {
    fireEvent.keyDown(modelPicker, { key: "ArrowDown" });
  });

  expect(fake.sent("harness.models")).toEqual([
    { hostKey: "defaults-host", harness: "fx", refresh: false },
  ]);
});
