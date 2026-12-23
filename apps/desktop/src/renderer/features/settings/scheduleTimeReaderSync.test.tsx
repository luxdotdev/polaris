import "../../test/dom.testing.ts";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { SCHEDULES_CAPABILITY, type Capability } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../../shared/api.ts";
import type { RoleDefault } from "../../../shared/contract.ts";
import { DEFAULT_SESSION_PREFS } from "../../../shared/sessionPrefs.ts";
import { createCommandRegistry } from "../../routes/commands.ts";
import { hostView } from "../../routes/fixtures.testing.ts";
import { createNavigation } from "../../routes/navigation.ts";
import { AppProvider } from "../../shell/hooks.ts";
import { type AppState, initialState } from "../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import {
  resetScheduleTimeReaderSync,
  ScheduleTimeReaderPublisher,
} from "./scheduleTimeReaderSync.ts";
import { settingsStore } from "./store.ts";
import { drained } from "../session/drain.testing.ts";
import { standInBridge } from "../bridge.ts";

let fake: FakeBridge;

/** Each fake Daemon's `schedules.timeReader`, by Host key; absent is the default, null. */
let stored: Map<string, RoleDefault | null>;

beforeEach(() => {
  resetScheduleTimeReaderSync();
  stored = new Map();
  fake = installFakeBridge();
  fake.answer("schedules.hostSettings", ({ hostKey }) => ({
    ok: true,
    value: { agentLimit: 10, timeReader: stored.get(hostKey) ?? null },
  }));
  fake.answer("schedules.setTimeReader", ({ hostKey, choice }) => {
    stored.set(hostKey, choice);

    return { ok: true, value: null };
  });
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  settingsStore.setState({ sessions: DEFAULT_SESSION_PREFS, version: "" });
});

const host = (key: string, capabilities: ReadonlyArray<Capability>, epoch = 1): HostView => {
  const base = hostView(key);

  return { ...base, status: { ...base.status, capabilities: [...capabilities], epoch } };
};

const setUser = (scheduleTimeReader: RoleDefault | null) =>
  settingsStore.setState({
    sessions: { ...DEFAULT_SESSION_PREFS, scheduleTimeReader },
    version: "0.9.0",
  });

const publish = (hosts: ReadonlyArray<HostView>) => {
  const store = createStore<AppState>(() => ({ ...initialState, hosts }));

  render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <ScheduleTimeReaderPublisher />
    </AppProvider>
  );

  return (next: ReadonlyArray<HostView>) => act(() => store.setState({ hosts: next }));
};

const LUNA = { harness: "codex", model: "gpt-6-luna", effort: "low" } as const;

test("a pick reaches every connected Host with schedules, and only those", async () => {
  setUser(null);
  publish([host("studio", [SCHEDULES_CAPABILITY]), host("pi", [])]);

  act(() => setUser(LUNA));

  await act(drained);
  expect([...stored]).toEqual([["studio", LUNA]]);
  expect(fake.sent("schedules.setTimeReader").map((i) => i.hostKey)).toEqual(["studio"]);
});

test("a Host that already holds the pick isn't written, and a reconnect re-checks it", async () => {
  stored.set("studio", LUNA);
  setUser(LUNA);
  const setHosts = publish([host("studio", [SCHEDULES_CAPABILITY])]);

  await act(drained);
  expect(fake.sent("schedules.hostSettings")).toHaveLength(1);
  expect(fake.sent("schedules.setTimeReader")).toEqual([]);

  // Its Daemon lost the setting; a new epoch writes it back.
  stored.delete("studio");
  setHosts([host("studio", [SCHEDULES_CAPABILITY], 2)]);
  await act(drained);
  expect(stored.get("studio")).toEqual(LUNA);
});
