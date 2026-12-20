import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as P from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { HostView } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { applyStatus } from "../store.ts";
import { HarnessTerminal, HOST_LOST, WAITING_FOR_HOST } from "./HarnessTerminal.tsx";

let fake: FakeBridge;

let opened = 0;

beforeEach(() => {
  fake = installFakeBridge();
  opened = 0;
  fake.answer("terminal.open", () => {
    opened++;

    return opened === 1
      ? { ok: true, value: { terminalId: P.TerminalId.make("t1") } }
      : { ok: false, error: { code: "TerminalError", message: "No shell on this Host" } };
  });
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const withHome = (home: boolean): HostView => {
  const base = hostView("vm");

  return {
    ...base,
    label: "Linux VM",
    status: {
      ...base.status,
      host: home
        ? new P.HostInfo({
            hostId: P.HostId.make("host-vm"),
            hostname: "vm",
            platform: "linux-x64",
            daemonVersion: "fixture",
            homeDir: "/home/vm",
            startedAt: "2026-10-30T00:00:00Z",
          })
        : null,
    },
  };
};

const mountHost = async (host: HostView) => {
  const store = createStore<AppState>(() => ({ ...initialState, hosts: [host] }));
  const exits: Array<number | null> = [];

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
        <HarnessTerminal
          hostKey="vm"
          argv={["/opt/claude", "login"]}
          onExit={(code) => void exits.push(code)}
          onClose={() => undefined}
        />
      </TooltipProvider>
    </AppProvider>
  );
  await act(async () => undefined);

  return { store, exits };
};

const mount = (home: boolean) => mountHost(withHome(home));

const setHome = async (store: StoreApi<AppState>, home: boolean) => {
  await act(async () => store.setState({ hosts: [withHome(home)] }));
};

/** The Host's Connection State changes; the client keeps its last `status.host` throughout. */
const setState = async (store: StoreApi<AppState>, state: HostView["status"]["state"]) => {
  const host = withHome(true);

  await act(async () =>
    store.setState({ hosts: [{ ...host, status: { ...host.status, state } }] })
  );
};

const frame = () => screen.getByTestId("harness-terminal");

const surface = () => frame().querySelector("[data-testid=terminal-surface]");

test("14-12: before the Host's home is known, the terminal says it is waiting, and opens once it is", async () => {
  const { store } = await mount(false);

  expect(frame().textContent).toContain("Waiting for the Host to connect");
  expect(fake.sent("terminal.open")).toEqual([]);

  await setHome(store, true);

  expect(fake.sent("terminal.open").map((o) => o.cwd)).toEqual(["/home/vm"]);
  expect(frame().textContent).not.toContain("Waiting for the Host");
});

test("14-12: Run again drops the old terminal at once, and a failed reopen shows only its failure", async () => {
  const { exits } = await mount(true);

  expect(surface()).not.toBeNull();
  await act(async () => applyStatus(P.TerminalId.make("t1"), { kind: "exited", code: 0 }));
  expect(exits).toEqual([0]);
  expect(surface()).not.toBeNull();

  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Run again" })));

  expect(fake.sent("terminal.close").map((c) => String(c.terminalId))).toEqual(["t1"]);
  expect(frame().dataset["phase"]).toBe("failed");
  expect(surface()).toBeNull();
  expect(frame().textContent).toContain("No shell on this Host");
});

test("14-12: a Host that goes away mid-run stops it, and coming back never runs it again unasked", async () => {
  const { store } = await mount(true);

  await setHome(store, false);
  expect(surface()).toBeNull();
  await setHome(store, true);

  expect(fake.sent("terminal.open")).toHaveLength(1);
  expect(frame().textContent).toContain("The Host disconnected");
  expect(frame().textContent).not.toContain("stopped");
});

test("14-12: the terminal's output is marked sensitive", async () => {
  await mount(true);

  expect(surface()?.closest("[data-sensitive]")).not.toBeNull();
});

/** Waits until the surface's xterm has mounted, which is when it would take focus. */
const xtermMounted = async () => {
  for (let waited = 0; waited < 2000; waited += 10) {
    if (surface()?.querySelector("textarea") != null) return;

    await act(async () => Bun.sleep(10));
  }

  throw new Error("the terminal never mounted");
};

const focusedInTerminal = () => surface()?.contains(document.activeElement) === true;

test("V-344: a terminal its Sign in click opened takes focus", async () => {
  await mount(true);
  await xtermMounted();

  expect(focusedInTerminal()).toBeTrue();
});

test("V-344: a waiting run whose Host connects later opens without taking focus", async () => {
  const { store } = await mount(false);

  await setHome(store, true);
  await xtermMounted();

  expect(focusedInTerminal()).toBeFalse();
});

test("V-344: a slow Host's terminal never takes focus from a field the user moved to meanwhile", async () => {
  let answer: () => void = () => undefined;

  fake.answer(
    "terminal.open",
    () =>
      new Promise((resolve) => {
        answer = () => resolve({ ok: true, value: { terminalId: P.TerminalId.make("t1") } });
      })
  );
  await mount(true);
  const other = document.body.appendChild(document.createElement("input"));

  other.focus();
  await act(async () => answer());
  await xtermMounted();

  expect(document.activeElement).toBe(other);
  other.remove();
});

test("RVX-1: a Host that disconnects keeps its last home, yet the run closes its terminal and waits", async () => {
  const { store } = await mount(true);

  await setState(store, "offline");

  expect(frame().dataset["phase"]).toBe("waiting");
  expect(surface()).toBeNull();
  expect(fake.sent("terminal.close").map((c) => String(c.terminalId))).toEqual(["t1"]);

  await setState(store, "connected");

  expect(fake.sent("terminal.open")).toHaveLength(1);
  expect(frame().textContent).toContain(HOST_LOST);
});

test("RVX-1: opening on a once-connected Host that is now offline waits rather than opening", async () => {
  const host = withHome(true);

  await mountHost({ ...host, status: { ...host.status, state: "offline" } });

  expect(frame().textContent).toContain(WAITING_FOR_HOST);
  expect(fake.sent("terminal.open")).toEqual([]);
});
