import "../../../test/dom.testing.ts";
import { type Capability, HARNESS_CATALOGUE } from "@polaris/protocol";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { HostView, IpcError, Result } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { polaris, standInBridge } from "../../bridge.ts";
import { drained } from "../../session/drain.testing.ts";
import { createOnboarding, OnboardingProvider } from "../index.ts";
import type { Availability } from "../model.ts";
import { Welcome } from "./Welcome.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const CLAUDE: Availability = {
  checkedAt: "2026-12-11T00:00:00.000Z",
  harnesses: [
    {
      harness: "claude",
      status: "ready",
      version: "2.1.4",
      minVersion: "2.0.0",
      olderThanTested: null,
      detail: null,
      signInArgv: null,
      signInKind: null,
      permissionModes: ["supervised"],
    },
  ],
};

/** What a real Daemon answers with nothing installed: every catalogue Harness, not installed. */
const NONE: Availability = {
  checkedAt: "2026-12-11T00:00:00.000Z",
  harnesses: HARNESS_CATALOGUE.map((entry) => ({
    harness: entry.kind,
    status: "not-installed" as const,
    version: null,
    minVersion: entry.minVersion,
    olderThanTested: null,
    detail: null,
    signInArgv: null,
    signInKind: null,
    permissionModes: [],
  })),
};

const local = (
  state: HostView["status"]["state"],
  capabilities: ReadonlyArray<Capability> = ["harness.availability"],
  epoch = 1
): HostView => {
  const base = hostView("local", state);

  return { ...base, status: { ...base.status, capabilities: [...capabilities], epoch } };
};

interface Pending {
  resolve: (result: Result<Availability>) => void;
}

/** The Welcome with `harness.availability` answered by hand, and `onboarding.found` as given. */
const mount = async (hosts: ReadonlyArray<HostView>, sshHosts: ReadonlyArray<string> | null) => {
  const fake: FakeBridge = installFakeBridge();
  const asks: Array<Pending> = [];

  fake.refuse("settings.get", { code: "Unsupported", message: "not in this test" });
  fake.answer("onboarding.found", () =>
    sshHosts === null
      ? new Promise(() => undefined)
      : { ok: true, value: { sshHosts: [...sshHosts], version: "0.3.0" } }
  );
  fake.answer(
    "harness.availability",
    () =>
      new Promise((resolve) => {
        asks.push({ resolve });
      })
  );

  const store: StoreApi<AppState> = createStore<AppState>(() => ({
    ...initialState,
    hosts: [...hosts],
    hostsListed: true,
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
      <OnboardingProvider value={createOnboarding({ api: polaris(), store })}>
        <Welcome />
      </OnboardingProvider>
    </AppProvider>
  );

  await act(async () => undefined);

  const answer = async (result: Result<Availability>, index = asks.length - 1) => {
    await act(async () => {
      asks[index]?.resolve(result);
      await drained();
    });
  };

  const setHosts = async (next: ReadonlyArray<HostView>) => {
    await act(async () => {
      store.setState({ hosts: [...next] });
      await drained();
    });
  };

  return { screen, asks, answer, setHosts };
};

const found = (screen: ReturnType<typeof render>) => screen.getByTestId("found").textContent ?? "";

const tagline = (screen: ReturnType<typeof render>) =>
  screen.getByText(/Launch, steer, and review/).textContent ?? "";

const FAILED: Result<Availability> = {
  ok: false,
  error: { code: "Timeout", message: "no answer" } satisfies IpcError,
};

describe("The Welcome's 'Found on this Mac' (07-7)", () => {
  test("before the local Daemon connects it is looking, not 'No agents yet', and names no Harness", async () => {
    const { screen } = await mount([local("reconnecting")], []);

    expect(found(screen)).toContain("Looking");
    expect(found(screen)).not.toContain("No agents yet");
    expect(tagline(screen)).toContain("your agents");
  });

  test("while the ask is in flight it is looking", async () => {
    const { screen, asks } = await mount([local("connected")], []);

    expect(asks).toHaveLength(1);
    expect(found(screen)).toContain("Looking");
  });

  test("an answer with Harnesses names them, in the footer and the tagline", async () => {
    const { screen, answer } = await mount([local("connected")], []);

    await answer({ ok: true, value: CLAUDE });
    expect(found(screen)).toContain("Claude Code 2.1.4");
    expect(tagline(screen)).toContain("Claude Code");
  });

  test("an empty answer, with the ssh hosts read, is 'No agents yet'", async () => {
    const { screen, answer } = await mount([local("connected")], []);

    await answer({ ok: true, value: NONE });
    expect(found(screen)).toContain("No agents yet");
  });

  test("a failed ask says it couldn't look, and a reconnect asks again", async () => {
    const { screen, answer, asks, setHosts } = await mount([local("connected")], []);

    await answer(FAILED);
    expect(found(screen)).toContain("Couldn't check");
    expect(found(screen)).not.toContain("No agents yet");

    await setHosts([local("reconnecting")]);
    await setHosts([local("connected", undefined, 2)]);
    expect(asks).toHaveLength(2);
    await answer({ ok: true, value: CLAUDE });
    expect(found(screen)).toContain("Claude Code 2.1.4");
  });

  test("a Daemon that can't report Harnesses says it couldn't look", async () => {
    const { screen } = await mount([local("connected", [])], []);

    expect(found(screen)).toContain("Couldn't check");
  });

  test("an empty answer before the ssh hosts are read is still looking", async () => {
    const { screen, answer } = await mount([local("connected")], null);

    await answer({ ok: true, value: NONE });
    expect(found(screen)).toContain("Looking");
  });

  test("with no local Host (a Windows PC) it says it couldn't look instead of looking forever", async () => {
    const { screen } = await mount([hostView("studio", "connected")], []);

    expect(found(screen)).toContain("Couldn't check");
  });
});
