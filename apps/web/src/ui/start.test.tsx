import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { rawBridge, standInBridge } from "../../../desktop/src/renderer/features/bridge.ts";
import { openItem } from "../../../desktop/src/renderer/features/mission-control/ui/open.ts";
import { scopedResults } from "../../../desktop/src/renderer/features/mission-control/ui/prompt/prefix.ts";
import { createCommandRegistry } from "../../../desktop/src/renderer/routes/commands.ts";
import { createNavigation } from "../../../desktop/src/renderer/routes/navigation.ts";
import { connect } from "../../../desktop/src/renderer/store/store.ts";
import { installFakeBridge } from "../../../desktop/src/renderer/test/bridge.testing.ts";
import { createHostSource } from "../bridge/index.ts";
import { createFakeCredentials } from "../fakeCredentials.ts";
import { type MountedWebApp, webCommands } from "../mount.tsx";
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
  test("a pending logout keeps sign-in unavailable until the retry succeeds", async () => {
    let pending = true;
    let update = () => {};

    view({
      ...authWith(async () => {
        throw new Error("offline");
      }),
      logout: {
        pending: () => pending,
        subscribe: (listener) => {
          update = listener;

          return () => {};
        },
        retry: () => {
          pending = false;
          update();
        },
      },
    });
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByText("Sign in to Polaris")).toBeNull();
    fireEvent.click(retry);
    expect(await screen.findByText("Sign in to Polaris")).not.toBeNull();
  });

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

  test("the second tab names the active tab and retries without assuming it is still signed in", async () => {
    let first = true;
    view(
      authWith(async () => {
        if (!first) return { needs: "sign-in" };
        first = false;

        return { needs: "other-tab" };
      })
    );
    await screen.findByText("Polaris is open in another tab");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Sign in to Polaris" })).not.toBeNull();
  });

  test("a 17th browser links to Account Settings to revoke one, then checks again", async () => {
    let watching = false;
    let attempts = 0;
    view(
      authWith(async () => {
        if (watching) throw new Error("Previous watcher still active");

        if (++attempts > 2) return { needs: "sign-in" };
        watching = true;

        return {
          needs: "browser-limit",
          account,
          close: () => {
            watching = false;
          },
        };
      })
    );

    await screen.findByRole("heading", { name: "Revoke a browser first" });
    expect(screen.queryByText("Couldn't reach Polaris Cloud")).toBeNull();
    expect(screen.getByRole("link", { name: "Open Account Settings" }).getAttribute("href")).toBe(
      "https://auth.example.test/account"
    );

    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await screen.findByRole("heading", { name: "Revoke a browser first" });
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByRole("heading", { name: "Sign in to Polaris" })).not.toBeNull();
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

const mountedApp = async (): Promise<MountedWebApp> => {
  installFakeBridge().answerOk("cache.get", []);
  const api = rawBridge();

  if (api === null) throw new Error("expected the fake bridge");
  const connection = connect(api);
  const cacheRead = Promise.withResolvers<void>();
  const stop = connection.store.subscribe(() => cacheRead.resolve());

  // The cached Hosts land before anything renders, so no update reaches React outside act.
  await cacheRead.promise;
  stop();
  const navigation = createNavigation({ app: connection.store, storage: null });

  return { connection, navigation, unmount: () => navigation.dispose() };
};

describe("Your hosts over the stage", () => {
  test("a Host that Needs Attention shows its card and the others their state", async () => {
    const app = await mountedApp();

    render(
      <HostsOverlay
        app={app}
        session={session}
        server="Polaris Cloud"
        rows={PREVIEW_ROWS}
        onSignOut={() => {}}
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

  test("Open Orchestrate goes to Orchestrate and closes it", async () => {
    const app = await mountedApp();
    const done = mock(() => undefined);

    app.navigation.actions.setMode("review");
    render(
      <HostsOverlay
        app={app}
        session={session}
        server="Polaris Cloud"
        rows={[]}
        onSignOut={() => {}}
        onDone={done}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Orchestrate" }));

    expect(app.navigation.store.getState().mode).toBe("orchestrate");
    expect(done).toHaveBeenCalled();
    app.unmount();
  });

  test("going anywhere from the title bar closes it, so it never covers the page asked for", async () => {
    const app = await mountedApp();
    const done = mock(() => undefined);

    render(
      <HostsOverlay
        app={app}
        session={session}
        server="Polaris Cloud"
        rows={[]}
        onSignOut={() => {}}
        onDone={done}
      />
    );
    expect(done).not.toHaveBeenCalled();

    act(() => app.navigation.actions.setMode("review"));

    expect(done).toHaveBeenCalledTimes(1);
    app.unmount();
  });
});

test.each(["Your hosts", "Mission Control"])(
  "%s closes the Web App even if upstream sign-out fails",
  async (path) => {
    const app = await mountedApp();
    const commands = createCommandRegistry();
    const auth = authWith(async () => session);
    const overlay = document.createElement("div");
    const container = document.createElement("div");
    document.body.append(container, overlay);
    const signOut = mock(() => Promise.reject(new Error("Account Server unavailable")));

    try {
      expect(
        scopedResults([], "commands", "sign out", commands).map((item) => item.title)
      ).not.toContain("Sign out of the Web App");
      render(
        <FirstRunView
          auth={{ ...auth, signOut }}
          openApp={(_element, _session, leave) => {
            commands.contribute(webCommands(leave));

            return { app, close: app.unmount };
          }}
          appElement={document.createElement("div")}
          overlayElement={overlay}
        />,
        { container }
      );
      const button = await screen.findByRole("button", { name: "Sign out" });
      await act(async () => {
        if (path === "Your hosts") fireEvent.click(button);
        else {
          fireEvent.click(screen.getByRole("button", { name: "Open Orchestrate" }));

          const row = scopedResults([], "commands", "sign out", commands).find(
            (item) => item.title === "Sign out of the Web App"
          );

          if (!row) throw new Error("No sign-out command");
          openItem(row, false, { actions: app.navigation.actions, hosts: [], commands });
        }
      });
      expect(await screen.findByRole("heading", { name: "Sign in to Polaris" })).not.toBeNull();
      expect(overlay.childElementCount).toBe(0);
      expect(signOut).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
      overlay.remove();
      container.remove();
    }
  }
);
