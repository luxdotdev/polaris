import "../../test/dom.testing.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { dismissToast, Toaster, TooltipProvider } from "@polaris/ui";
import { type Capability, HostId, HostInfo } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import type { HostView, Result } from "../../../shared/api.ts";
import type { SaveCopyEvent } from "../../../shared/saveCopyContract.ts";
import { createCommandRegistry } from "../../routes/commands.ts";
import { hostView } from "../../routes/fixtures.testing.ts";
import { createNavigation } from "../../routes/navigation.ts";
import { AppProvider } from "../../shell/hooks.ts";
import { type AppState, initialState } from "../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { Breadcrumbs } from "../editor/ui/Breadcrumbs.tsx";
import { resetSaveCopy, saveCopy } from "./store.ts";
import { saveableHost } from "./target.ts";

const withInfo = (host: HostView, capabilities: Capability[] = []): HostView => ({
  ...host,
  label: host.kind === "local" ? "This Mac" : "Pi Lab",
  status: {
    ...host.status,
    capabilities,
    host: new HostInfo({
      hostId: HostId.make(`h-${host.key}`),
      hostname: host.key,
      platform: "linux-arm64",
      daemonVersion: "0.1.0",
      homeDir: "/home/sam",
      startedAt: "2026-12-01T00:00:00.000Z",
    }),
  },
});

const LOCAL = withInfo(hostView("local"));

const REMOTE = withInfo(hostView("pi"), ["files.archive"]);

let bridge: FakeBridge;

const mount = (children: React.ReactNode) => {
  const store = createStore<AppState>(() => ({ ...initialState, hosts: [LOCAL, REMOTE] }));

  return render(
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
      <TooltipProvider>
        {children}
        <Toaster />
      </TooltipProvider>
    </AppProvider>
  );
};

beforeEach(() => {
  bridge = installFakeBridge();
});

afterEach(() => {
  resetSaveCopy();
  cleanup();
});

describe("the breadcrumbs' save button", () => {
  test("is hidden for a file on this machine's Host", () => {
    mount(<Breadcrumbs hostKey="local" path="/Users/sam/repo/a.ts" root="/Users/sam/repo" />);

    expect(screen.queryByTestId("save-copy-button")).toBeNull();
  });

  test("shows for a remote Host's file and asks main to save it", async () => {
    mount(<Breadcrumbs hostKey="pi" path="/home/sam/repo/trace.parquet" root="/home/sam/repo" />);

    const button = screen.getByRole("button", { name: "Save a copy to this Mac…" });

    act(() => button.click());

    await waitFor(() =>
      expect(bridge.sent("files.saveCopy")).toEqual([
        {
          hostId: HostId.make("h-pi"),
          path: "/home/sam/repo/trace.parquet",
          kind: "file",
          suggestedName: "trace.parquet",
        },
      ])
    );
  });
});

describe("which entries a Host can save", () => {
  test("a folder needs a Daemon that announces files.archive; a file doesn't", () => {
    const older = withInfo(hostView("vm"));

    expect(saveableHost(older, "folder")).toBeNull();
    expect(saveableHost(older, "file")).toBe(HostId.make("h-vm"));
    expect(saveableHost(REMOTE, "folder")).toBe(HostId.make("h-pi"));
    expect(saveableHost(LOCAL, "file")).toBeNull();
  });
});

const MB = 1024 * 1024;

const event = (patch: Partial<SaveCopyEvent>): SaveCopyEvent => ({
  id: "t1",
  name: "trace-export.parquet",
  hostLabel: "Pi Lab",
  state: "saving",
  bytesDone: 42 * MB,
  bytesTotal: 180 * MB,
  ...patch,
});

const push = (e: SaveCopyEvent) =>
  act(() => {
    for (const feed of bridge.feeds("files.saveCopyEvents")) feed.listener.items([e]);
  });

const INPUT = {
  hostId: HostId.make("h-pi"),
  path: "/home/sam/exports/trace-export.parquet",
  kind: "file" as const,
  suggestedName: "trace-export.parquet",
};

describe("transfer toasts", () => {
  afterEach(() => dismissToast("t1"));

  test("render saving, then saved, from the events, replacing one toast", async () => {
    bridge.answerOk("files.saveCopy", "t1");
    mount(null);
    await act(() => saveCopy(INPUT));

    push(event({}));
    expect(await screen.findByText("Saving trace-export.parquet")).not.toBeNull();
    expect(screen.getByText("From Pi Lab · 42 of 180 MB")).not.toBeNull();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("23");

    act(() => screen.getByRole("button", { name: "Cancel" }).click());
    expect(bridge.sent("files.cancelSaveCopy")).toEqual([{ id: "t1" }]);

    push(event({ state: "saved", bytesDone: 180 * MB, localPath: "/Users/sam/Downloads/x" }));
    expect(await screen.findByText("Saved trace-export.parquet")).not.toBeNull();
    expect(screen.queryByText("Saving trace-export.parquet")).toBeNull();
    expect(screen.getByText("/Users/sam/Downloads/x")).not.toBeNull();

    act(() => screen.getByRole("button", { name: "Show in Finder" }).click());
    expect(bridge.sent("files.revealSaved")).toEqual([{ localPath: "/Users/sam/Downloads/x" }]);
  });

  test.each([
    ["host-offline", "Host offline"],
    ["read-failed", "Couldn't read file"],
    ["write-failed", "Couldn't write to disk"],
  ] as const)("a %s failure says so and Retry asks again", async (error, copy) => {
    bridge.answerOk("files.saveCopy", "t1");
    mount(null);
    await act(() => saveCopy(INPUT));

    push(event({ state: "failed", error }));
    expect(await screen.findByText("Couldn't save trace-export.parquet")).not.toBeNull();
    expect(screen.getByText(copy)).not.toBeNull();

    act(() => screen.getByRole("button", { name: "Retry" }).click());
    await waitFor(() => expect(bridge.sent("files.saveCopy")).toEqual([INPUT, INPUT]));
  });

  test("an event that arrives before the request answers still shows, and cancelled takes it down", async () => {
    let answer: (r: Result<string | null>) => void = () => undefined;

    bridge.answer("files.saveCopy", () => new Promise((resolve) => (answer = resolve)));
    mount(null);
    const started = saveCopy(INPUT);

    push(event({ bytesTotal: null, bytesDone: 3 * MB }));
    expect(await screen.findByText("From Pi Lab · 3.0 MB")).not.toBeNull();

    answer({ ok: true, value: "t1" });
    await act(() => started);

    push(event({ state: "cancelled" }));

    // Sonner unmounts a dismissed toast after its exit; waitFor's polling starves that timer.
    for (let i = 0; i < 100 && screen.queryByText("Saving trace-export.parquet") !== null; i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText("Saving trace-export.parquet")).toBeNull();
  });
});
