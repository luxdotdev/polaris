import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@polaris/ui";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { HostView, Result } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { autoArchives } from "./archiveMachine.ts";
import { ArchiveCard } from "./AutoArchive.tsx";
import { drained } from "../../session/drain.testing.ts";

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  autoArchives.clear();
});

const host = (state: HostView["status"]["state"], epoch = 1): HostView => {
  const view = hostView("mac", state);

  return {
    ...view,
    label: "Vega Studio",
    status: { ...view.status, epoch, capabilities: ["sessions.auto-archive"] },
  };
};

const mount = (first: HostView) => {
  const store: StoreApi<AppState> = createStore<AppState>(() => ({
    ...initialState,
    hosts: [first],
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
        <ArchiveCard />
      </TooltipProvider>
    </AppProvider>
  );

  return { setHost: (next: HostView) => act(() => store.setState({ hosts: [next] })) };
};

const select = () =>
  screen.getByRole("combobox", { name: "Archive dormant sessions on Vega Studio" });

const choose = async (label: string) => {
  await act(async () => {
    fireEvent.keyDown(select(), { key: "ArrowDown" });
  });
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("option", { name: label }), { key: "Enter" });
  });
};

const settle = () => act(drained);

describe("Archive dormant sessions, one Host's row (13-6)", () => {
  test("a refused read says so and offers Retry, not a Loading… select for good", async () => {
    fake.refuse("sessions.autoArchive", { code: "Timeout", message: "The host didn't answer" });
    mount(host("connected"));
    await settle();

    expect(screen.queryByRole("combobox")?.textContent ?? null).not.toBe("Loading…");
    expect(screen.getByText(/Couldn't read/)).not.toBeNull();

    fake.answerOk("sessions.autoArchive", { afterDays: 7 });
    await act(async () => screen.getByRole("button", { name: "Retry" }).click());
    await settle();

    expect(select().textContent).toBe("After 7 days");
  });

  // The offline rows of the catalog can't be reached: SettingsHostRow draws Offline, not the select.
  test("an offline Host shows Offline, is not asked, and shows its value again on reconnect", async () => {
    fake.answerOk("sessions.autoArchive", { afterDays: 7 });
    const { setHost } = mount(host("offline"));
    await settle();

    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("Offline")).not.toBeNull();
    expect(fake.sent("sessions.autoArchive")).toHaveLength(0);

    setHost(host("connected", 2));
    await settle();

    expect(select().textContent).toBe("After 7 days");
  });

  test("a read that started before a save never overwrites the saved value", async () => {
    let answerRead: (result: Result<{ readonly afterDays: number | null }>) => void = () => {};

    fake.answerOk("sessions.autoArchive", { afterDays: 7 });
    const { setHost } = mount(host("connected"));
    await settle();

    fake.answer(
      "sessions.autoArchive",
      () =>
        new Promise((resolve) => {
          answerRead = resolve;
        })
    );
    setHost(host("reconnecting"));
    setHost(host("connected", 2));
    await settle();
    expect(fake.sent("sessions.autoArchive")).toHaveLength(2);

    await choose("After 14 days");
    await act(async () => answerRead({ ok: true, value: { afterDays: 7 } }));
    await settle();

    expect(select().textContent).toBe("After 14 days");
  });
});

/** A Host that commits each save when it gets to it, and answers each read with what it holds. */
const lagging = (start: number | null) => {
  let held = start;

  const saves: Array<{ readonly afterDays: number | null; readonly reply: (ok: boolean) => void }> =
    [];

  fake.answer("sessions.autoArchive", () => ({ ok: true, value: { afterDays: held } }));
  fake.answer(
    "sessions.setAutoArchive",
    ({ settings }) =>
      new Promise<Result<null>>((resolve) =>
        saves.push({
          afterDays: settings.afterDays,
          reply: (ok) => {
            if (ok) held = settings.afterDays;
            resolve(
              ok
                ? { ok: true, value: null }
                : { ok: false, error: { code: "Refused", message: "No" } }
            );
          },
        })
      )
  );

  return {
    settle: async (index: number, ok: boolean) => {
      await act(async () => saves[index]?.reply(ok));
      await settle();
    },
  };
};

describe("Archive dormant sessions across a reconnect and quick saves (13-6)", () => {
  test("a Host that drops after its value was read shows Offline, not the stale select", async () => {
    fake.answerOk("sessions.autoArchive", { afterDays: 7 });
    const { setHost } = mount(host("connected"));
    await settle();
    expect(select().textContent).toBe("After 7 days");

    setHost(host("reconnecting"));

    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("Offline")).not.toBeNull();
  });

  test("a reconnect while a save is out reads the Host once the save settles, not before", async () => {
    const daemon = lagging(7);
    const { setHost } = mount(host("connected"));
    await settle();

    await choose("After 14 days");
    setHost(host("reconnecting"));
    setHost(host("connected", 2));
    await settle();
    expect(fake.sent("sessions.autoArchive")).toHaveLength(1);
    await daemon.settle(0, true);
    expect(fake.sent("sessions.autoArchive")).toHaveLength(2);

    expect(select().textContent).toBe("After 14 days");
  });

  test("of two quick saves, the first refused, the row ends on the second", async () => {
    const daemon = lagging(7);
    mount(host("connected"));
    await settle();

    await choose("After 14 days");
    await choose("After 30 days");
    await daemon.settle(0, false);
    await daemon.settle(1, true);

    expect(select().textContent).toBe("After 30 days");
    expect(fake.sent("sessions.autoArchive")).toHaveLength(1);
  });
});
