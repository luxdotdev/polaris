import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import * as P from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView, Plain, RequestOutput } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { applyStatus } from "../../terminal/store.ts";
import { DEFAULT_POLICY } from "../model/reviewer.ts";
import { ReviewerPage } from "./ReviewerPage.tsx";

let fake: FakeBridge;

// Host keys of their own: availability reports live in a module store for the whole run.
const HOSTS = [
  ["rv-studio", "Studio"],
  ["rv-pi", "Pi"],
] as const;

const SETTINGS: RequestOutput<"review.reviewerSettings"> = {
  settings: {
    default: { harness: "claude", model: null, effort: null },
    workspaces: {},
    ...DEFAULT_POLICY,
    walkthrough: { enabled: false, harness: null, model: null, effort: null },
  },
  resolved: { choice: null, source: "settings", note: null },
};

beforeEach(() => {
  fake = installFakeBridge();
  fake.refuse("terminal.open", { code: "TerminalError", message: "no terminal in tests" });
  fake.answerOk("review.reviewerSettings", SETTINGS);
  fake.answerOk("harness.availability", REPORT("needs-sign-in"));
  fake.refuse("harness.models", { code: "Unsupported", message: "no models in tests" });
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const host = (key: string, label: string): HostView => {
  const base = hostView(key);

  return {
    ...base,
    label,
    status: {
      ...base.status,
      capabilities: ["review.reviewer-settings", "harness.availability"],
      host: new P.HostInfo({
        hostId: P.HostId.make(`host-${key}`),
        hostname: key,
        platform: "linux-x64",
        daemonVersion: "fixture",
        homeDir: `/home/${key}`,
        startedAt: "2026-10-30T00:00:00Z",
      }),
    },
  };
};

const claude = (status: P.HarnessAvailability["status"]): Plain<P.HarnessAvailability> => ({
  harness: "claude",
  status,
  version: "2.1.312",
  minVersion: "2.1.0",
  signInKind: null,
  olderThanTested: null,
  detail: null,
  signInArgv: ["/opt/claude", "login"],
  permissionModes: ["plan", "supervised", "auto-edits", "auto", "full-access"],
});

const REPORT = (status: P.HarnessAvailability["status"]) => ({
  checkedAt: "2026-10-30T00:00:00Z",
  harnesses: [claude(status)],
});

/** The Host's availability watch reports `status` for Claude Code. */
const probe = async (hostKey: string, status: P.HarnessAvailability["status"]) => {
  await act(async () => {
    for (const feed of fake.feeds("harness.availability"))
      if (feed.input.hostKey === hostKey) feed.listener.items([REPORT(status)]);
  });
};

const mount = async () => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: HOSTS.map(([key, label]) => host(key, label)),
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <ReviewerPage />
      </TooltipProvider>
    </AppProvider>
  );
  await act(async () => undefined);

  for (const [key] of HOSTS) await probe(key, "needs-sign-in");
};

const row = (hostKey: string) => {
  const found = screen.getAllByTestId("reviewer-host").find((r) => r.dataset["host"] === hostKey);

  if (found === undefined) throw new Error(`no row for ${hostKey}`);

  return within(found);
};

const signIn = async (hostKey: string) => {
  await act(async () =>
    fireEvent.click(row(hostKey).getByRole("button", { name: "Sign in in terminal" }))
  );
};

const opens = () => fake.sent("terminal.open").map((o) => o.hostKey);

test("13-5: a sign-in never runs again by itself when its row stops and starts needing sign-in", async () => {
  await mount();
  await signIn("rv-studio");
  expect(opens()).toEqual(["rv-studio"]);

  await probe("rv-studio", "ready");
  await probe("rv-studio", "needs-sign-in");

  expect(opens()).toEqual(["rv-studio"]);
});

test("13-5: a second Host's sign-in leaves the first Host's terminal open", async () => {
  await mount();
  await signIn("rv-studio");
  await signIn("rv-pi");

  expect(row("rv-studio").queryByTestId("harness-terminal")).not.toBeNull();
  expect(row("rv-pi").queryByTestId("harness-terminal")).not.toBeNull();
});

test("13-5: the command's last output stays after it exits, as on Harnesses, and the Host is probed again", async () => {
  fake.answerOk("terminal.open", { terminalId: P.TerminalId.make("rv-t1") });
  await mount();
  await signIn("rv-studio");
  await act(async () => applyStatus(P.TerminalId.make("rv-t1"), { kind: "exited", code: 0 }));

  expect(row("rv-studio").queryByTestId("harness-terminal")).not.toBeNull();
  expect(fake.sent("harness.availability").filter((a) => a.refresh)).toEqual([
    { hostKey: "rv-studio", refresh: true },
  ]);
});
