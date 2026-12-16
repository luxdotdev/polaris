import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { rawBridge, standInBridge } from "../../../desktop/src/renderer/features/bridge.ts";
import { createNavigation } from "../../../desktop/src/renderer/routes/navigation.ts";
import { connect } from "../../../desktop/src/renderer/store/store.ts";
import { installFakeBridge } from "../../../desktop/src/renderer/test/bridge.testing.ts";
import { createHostSource } from "../bridge/index.ts";
import { createFakeCredentials } from "../fakeCredentials.ts";
import type { MountedWebApp } from "../mount.tsx";
import type { WebAuth, WebSession } from "./auth.ts";
import { FirstRun } from "./firstRun.ts";
import { PREVIEW_ROWS } from "./preview.tsx";
import { FirstRunView, HostsOverlay } from "./start.tsx";

const account = { handle: "rvale", hostCount: 3 };

const session: WebSession = {
  account,
  credentials: createFakeCredentials(),
  hosts: createHostSource(),
};

const authWith = (open: WebAuth["open"]) => ({
  open,
  signIn: mock((_method: "passkey" | "github") => undefined),
  stepUp: mock(() => undefined),
  signOut: mock(async () => undefined),
  server: { label: "Polaris Cloud", settingsUrl: "https://auth.example.test/account" },
});

const view = (auth: WebAuth, initial?: FirstRun) =>
  render(
    <FirstRunView
      auth={auth}
      openApp={() => {
        throw new Error("no app in this test");
      }}
      appElement={document.createElement("div")}
      overlayElement={document.createElement("div")}
      initial={initial}
    />
  );

afterEach(() => {
  cleanup();
  standInBridge(null);
});

describe("the first run's screens", () => {
  test("a browser that can't hold a passkey is told so, not that the server is down", async () => {
    const unsupported = Object.assign(new Error("no WebAuthn"), { name: "BrowserUnsupported" });

    view(authWith(() => Promise.reject(unsupported)));

    expect(await screen.findByText("This browser can't open your hosts")).not.toBeNull();
  });

  test("any other failure names the Account Server and offers Try again, which asks once more", async () => {
    const open = mock(() => Promise.reject(new Error("fetch failed")));

    view(authWith(open));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByText("Couldn't reach Polaris Cloud");

    expect(open).toHaveBeenCalledTimes(2);
  });

  test("sign-in leaves once: both buttons lock while the page goes to the Account Server", async () => {
    const auth = authWith(async () => ({ needs: "sign-in" }));

    view(auth);
    fireEvent.click(await screen.findByRole("button", { name: "Continue with GitHub" }));
    fireEvent.click(screen.getByRole("button", { name: "Opening GitHub…" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in with a passkey" }));

    expect(auth.signIn.mock.calls).toEqual([["github"]]);
  });

  test("the passkey step names the Account and its Hosts, and Sign out goes back to sign-in", async () => {
    const auth = authWith(() => new Promise(() => undefined));

    view(auth, FirstRun.Passkey({ account, leaving: false }));
    expect(
      screen.getByText(/Signed in as @rvale\..*the 3 hosts bound to your account/)
    ).not.toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    });

    expect(auth.signOut).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { name: "Sign in to Polaris" })).not.toBeNull();
  });
});

const mountedApp = (): MountedWebApp => {
  installFakeBridge().answerOk("cache.get", []);
  const api = rawBridge();

  if (api === null) throw new Error("expected the fake bridge");
  const connection = connect(api);
  const navigation = createNavigation({ app: connection.store, storage: null });

  return { connection, navigation, unmount: () => navigation.dispose() };
};

describe("Your hosts over the stage", () => {
  test("a Host that Needs Attention shows its card and the others their state", () => {
    const app = mountedApp();

    render(
      <HostsOverlay
        app={app}
        session={session}
        server="Polaris Cloud"
        rows={PREVIEW_ROWS}
        onDone={() => undefined}
      />
    );

    expect(
      screen.getByText("Update Polaris on Raspberry Pi 4 from the Desktop App")
    ).not.toBeNull();
    expect(screen.getByText("Connected · 38 ms")).not.toBeNull();
    expect(screen.getAllByText("Needs attention")).toHaveLength(1);
    app.unmount();
  });

  test("Open Orchestrate goes to Orchestrate and closes it", () => {
    const app = mountedApp();
    const done = mock(() => undefined);

    app.navigation.actions.setMode("review");
    render(
      <HostsOverlay app={app} session={session} server="Polaris Cloud" rows={[]} onDone={done} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Orchestrate" }));

    expect(app.navigation.store.getState().mode).toBe("orchestrate");
    expect(done).toHaveBeenCalled();
    app.unmount();
  });

  test("going anywhere from the title bar closes it, so it never covers the page asked for", () => {
    const app = mountedApp();
    const done = mock(() => undefined);

    render(
      <HostsOverlay app={app} session={session} server="Polaris Cloud" rows={[]} onDone={done} />
    );
    expect(done).not.toHaveBeenCalled();

    act(() => app.navigation.actions.setMode("review"));

    expect(done).toHaveBeenCalledTimes(1);
    app.unmount();
  });
});
