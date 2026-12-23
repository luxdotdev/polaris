import "../../test/dom.testing.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { dismissToast } from "@polaris/ui";
import { HostId } from "@polaris/protocol";
import type { Result } from "../../../shared/api.ts";
import type { SaveCopyEvent } from "../../../shared/saveCopyContract.ts";
import { hostView } from "../../routes/fixtures.testing.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { Breadcrumbs } from "../editor/ui/Breadcrumbs.tsx";
import { LOCAL, mountApp, REMOTE, withInfo } from "./fixtures.testing.tsx";
import { shortLocalPath } from "./model.ts";
import { resetSaveCopy, saveCopy } from "./store.ts";
import { saveableHost } from "./target.ts";

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
});

afterEach(() => {
  resetSaveCopy();
  // Sonner keeps toasts across files: none of ours may greet the next one.
  dismissToast();
  cleanup();
  standInBridge(null);
});

describe("the breadcrumbs' save button", () => {
  test("is hidden for a file on this machine's Host", () => {
    mountApp(<Breadcrumbs hostKey="local" path="/Users/sam/repo/a.ts" root="/Users/sam/repo" />);

    expect(screen.queryByTestId("save-copy-button")).toBeNull();
  });

  test("shows for a remote Host's file and asks main to save it", async () => {
    mountApp(
      <Breadcrumbs hostKey="pi" path="/home/sam/repo/trace.parquet" root="/home/sam/repo" />
    );

    act(() => screen.getByRole("button", { name: "Save a copy to this Mac…" }).click());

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

test.each([
  ["/Users/sam/Downloads/x.csv", "~/Downloads/x.csv"],
  ["/home/sam/x.csv", "~/x.csv"],
  ["C:\\Users\\sam\\Downloads\\x.csv", "~\\Downloads\\x.csv"],
  ["/Volumes/X10 Pro/x.csv", "/Volumes/X10 Pro/x.csv"],
  ["/Users/samantha", "~"],
])("a saved path %s reads %s", (path, shown) => {
  expect(shortLocalPath(path)).toBe(shown);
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

const feed = () => bridge.feeds("files.saveCopyEvents");

const push = (e: SaveCopyEvent) =>
  act(() => {
    for (const open of feed()) open.listener.items([e]);
  });

const INPUT = {
  hostId: HostId.make("h-pi"),
  path: "/home/sam/exports/trace-export.parquet",
  kind: "file" as const,
  suggestedName: "trace-export.parquet",
};

/** The toast holding `text`; Sonner may still be unmounting another file's toast. */
const toastOf = (text: string | RegExp) => screen.getByText(text).closest('[data-slot="toast"]');

/** Sonner marks a dismissed toast removed, then unmounts it after its exit. */
const gone = (text: string) =>
  waitFor(() => {
    const toast = screen.queryByText(text)?.closest("[data-sonner-toast]");

    expect(toast?.getAttribute("data-removed") ?? "true").toBe("true");
  });

/** The second line of progress; past a second, the time left follows it. */
const AT_90_MB = /^From Pi Lab · 90 of 180 MB/;

/** A request main answers only when the test says so, as when its events come first. */
const held = () => {
  let answer: (r: Result<string | null>) => void = () => undefined;

  bridge.answer("files.saveCopy", () => new Promise((resolve) => (answer = resolve)));

  return (r: Result<string | null>) => answer(r);
};

describe("transfer toasts", () => {
  test("saving is replaced in place by saved, which names the file at ~/ and reveals it", async () => {
    bridge.answerOk("files.saveCopy", "t1");
    mountApp(null);
    await act(() => saveCopy(INPUT));

    push(event({}));
    expect(await screen.findByText("Saving trace-export.parquet")).not.toBeNull();
    expect(screen.getByText("From Pi Lab · 42 of 180 MB").className).toContain("tabular-nums");
    const bar = screen.getByRole("progressbar", { name: "Saving trace-export.parquet" });

    expect(bar.getAttribute("aria-valuenow")).toBe("23");
    const toast = toastOf("Saving trace-export.parquet");

    push(event({ bytesDone: 90 * MB }));
    expect(await screen.findByText(AT_90_MB)).not.toBeNull();
    expect(toastOf(AT_90_MB)).toBe(toast);

    push(event({ state: "saved", bytesDone: 180 * MB, localPath: "/Users/sam/Downloads/x" }));
    expect(await screen.findByText("Saved trace-export.parquet")).not.toBeNull();
    expect(screen.queryByText("Saving trace-export.parquet")).toBeNull();
    expect(screen.getByText("~/Downloads/x").tagName).toBe("CODE");

    act(() => screen.getByRole("button", { name: "Show in Finder" }).click());
    expect(bridge.sent("files.revealSaved")).toEqual([{ localPath: "/Users/sam/Downloads/x" }]);
  });

  test("byte counts stay out of the live region; the title still speaks", async () => {
    bridge.answerOk("files.saveCopy", "t1");
    mountApp(null);
    await act(() => saveCopy(INPUT));

    push(event({}));
    const line = await screen.findByText("From Pi Lab · 42 of 180 MB");

    expect(line.closest("[aria-live]")?.getAttribute("aria-live")).toBe("off");
    expect(
      screen
        .getByText("Saving trace-export.parquet")
        .closest("[aria-live]")
        ?.getAttribute("aria-live")
    ).toBe("polite");
  });

  test("cancelled takes down a toast that is still up", async () => {
    bridge.answerOk("files.saveCopy", "t1");
    mountApp(null);
    await act(() => saveCopy(INPUT));

    push(event({}));
    await screen.findByRole("button", { name: "Cancel" });

    push(event({ state: "cancelled" }));
    await gone("Saving trace-export.parquet");
  });

  test.each([
    ["host-offline", "Host offline"],
    ["read-failed", "Couldn't read file"],
    ["write-failed", "Couldn't write to disk"],
  ] as const)("a %s failure says so and Retry asks again", async (error, copy) => {
    bridge.answerOk("files.saveCopy", "t1");
    mountApp(null);
    await act(() => saveCopy(INPUT));

    push(event({ state: "failed", error }));
    expect(await screen.findByText("Couldn't save trace-export.parquet")).not.toBeNull();
    expect(screen.getByText(copy)).not.toBeNull();

    act(() => screen.getByRole("button", { name: "Retry" }).click());
    await waitFor(() => expect(bridge.sent("files.saveCopy")).toEqual([INPUT, INPUT]));
  });

  test("progress before the request answers shows, and its Cancel works", async () => {
    const answer = held();

    mountApp(null);
    const started = saveCopy(INPUT);

    push(event({ bytesTotal: null, bytesDone: 3 * MB }));
    expect(await screen.findByText("From Pi Lab · 3.0 MB")).not.toBeNull();
    act(() => screen.getByRole("button", { name: "Cancel" }).click());
    expect(bridge.sent("files.cancelSaveCopy")).toEqual([{ id: "t1" }]);

    answer({ ok: true, value: "t1" });
    await act(() => started);
  });

  test("a failure before the request answers offers Retry only once it can ask again", async () => {
    const answer = held();

    mountApp(null);
    const started = saveCopy(INPUT);

    push(event({ state: "failed", error: "host-offline" }));
    expect(await screen.findByText("Couldn't save trace-export.parquet")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    answer({ ok: true, value: "t1" });
    await act(() => started);

    bridge.answerOk("files.saveCopy", "t2");
    const retry = await screen.findByRole("button", { name: "Retry" });

    act(() => retry.click());
    await waitFor(() => expect(bridge.sent("files.saveCopy")).toEqual([INPUT, INPUT]));
  });

  test("a save panel that couldn't open is reported with Retry; a cancelled one says nothing", async () => {
    bridge.answerOk("files.saveCopy", null);
    mountApp(null);

    expect(await act(() => saveCopy(INPUT))).toBeNull();
    expect(screen.queryByText(/trace-export\.parquet/)).toBeNull();

    bridge.refuse("files.saveCopy", {
      code: "SaveUnavailable",
      message: "Could not open the save panel",
    });
    expect(await act(() => saveCopy(INPUT))).toBeNull();
    expect(await screen.findByText("Couldn't save trace-export.parquet")).not.toBeNull();
    expect(screen.getByText("Couldn't open the save panel")).not.toBeNull();

    bridge.answerOk("files.saveCopy", null);
    act(() => screen.getByRole("button", { name: "Retry" }).click());
    await waitFor(() => expect(bridge.sent("files.saveCopy")).toEqual([INPUT, INPUT, INPUT]));
  });

  test("a feed that ends mid-transfer stops claiming progress", async () => {
    bridge.answerOk("files.saveCopy", "t1");
    mountApp(null);
    await act(() => saveCopy(INPUT));

    push(event({}));
    expect(await screen.findByRole("progressbar")).not.toBeNull();

    act(() => feed()[0]?.listener.end?.(null));
    expect(await screen.findByText("Lost track of saving trace-export.parquet")).not.toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();

    await act(() => saveCopy(INPUT));
    expect(feed()).toHaveLength(2);
  });
});
