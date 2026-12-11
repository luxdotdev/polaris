import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import * as P from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore, type StoreApi } from "zustand/vanilla";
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

let app: StoreApi<AppState>;

const mount = async () => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: HOSTS.map(([key, label]) => host(key, label)),
  }));

  app = store;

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

/** A Host's open sign-in terminal, which sits beside the rows rather than in its row. */
const terminal = (label: string) => screen.queryByLabelText(`Sign in to Claude Code on ${label}`);

const pressed = (hostKey: string) =>
  row(hostKey).getByRole("button", { name: "Sign in in terminal" }).getAttribute("aria-pressed");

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

  expect(terminal("Studio")).not.toBeNull();
  expect(terminal("Pi")).not.toBeNull();
  expect([pressed("rv-studio"), pressed("rv-pi")]).toEqual(["true", "true"]);
});

test("13-5: the command's last output stays after it exits, as on Harnesses, and the Host is probed again", async () => {
  fake.answerOk("terminal.open", { terminalId: P.TerminalId.make("rv-t1") });
  await mount();
  await signIn("rv-studio");
  await act(async () => applyStatus(P.TerminalId.make("rv-t1"), { kind: "exited", code: 0 }));

  expect(terminal("Studio")).not.toBeNull();
  expect(fake.sent("harness.availability").filter((a) => a.refresh)).toEqual([
    { hostKey: "rv-studio", refresh: true },
  ]);
});

test("RVX-8: a sign-in is pressed only on its own row, and its terminal sits outside the rows", async () => {
  await mount();
  await signIn("rv-studio");

  expect([pressed("rv-studio"), pressed("rv-pi")]).toEqual(["true", "false"]);
  expect(terminal("Studio")?.closest("[data-testid=reviewer-host]")).toBeNull();
});

test("RVX-8: a Host that leaves the rows for a moment keeps its open sign-in, never running it again", async () => {
  await mount();
  await signIn("rv-studio");
  const all = app.getState().hosts;

  await act(async () => app.setState({ hosts: all.filter((h) => h.key !== "rv-studio") }));
  await act(async () => app.setState({ hosts: all }));

  expect(terminal("Studio")).not.toBeNull();
  expect(opens()).toEqual(["rv-studio"]);
});
