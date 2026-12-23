import "../../../test/dom.testing.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { WorkspaceId } from "@polaris/protocol";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { png } from "../../../../shared/raster/fixtures.testing.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { EditorPlaceProvider } from "../../editor-links/index.ts";
import { explorerKey, explorerOf, resetExplorers } from "../../editor/explorer/data/store.ts";
import { LOCAL, mountApp, REMOTE, withInfo } from "../../save-copy/fixtures.testing.tsx";
import { resetSaveCopy } from "../../save-copy/store.ts";
import Streamed from "./markdown/Streamed.tsx";
import { TurnMenu } from "./turnMenu.tsx";
import { drained } from "../drain.testing.ts";

const WORKSPACE = WorkspaceId.make("w");

const WINDOWS = withInfo(hostView("win"), ["files.read"], "win32-x64");

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
  bridge.answerOk("files.read", {
    size: 100,
    mimeType: "image/png",
    content: { kind: "bytes", bytes: png(8, 8) },
  });
});

afterEach(() => {
  resetSaveCopy();
  resetExplorers();
  cleanup();
  standInBridge(null);
});

const reply = (hostKey: string, root: string, windows: boolean, text: string) =>
  mountApp(
    <EditorPlaceProvider value={{ hostKey, root, windows, workspaceId: WORKSPACE }}>
      <TurnMenu
        hostKey={hostKey}
        sessionId="s-1"
        turnId="t-1"
        message={text}
        live={false}
        onOpenDiff={() => undefined}
      >
        <div data-testid="reply">
          <Streamed text={text} live={false} />
        </div>
      </TurnMenu>
    </EditorPlaceProvider>,
    [LOCAL, REMOTE, WINDOWS]
  );

/** Right-clicks the reply's file link and returns the menu's labels. */
const menuOnLink = async () => {
  await act(async () => void fireEvent.contextMenu(screen.getByTestId("file-link")));

  return within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
};

describe("Save a copy from a transcript link", () => {
  test.each([
    ["a Windows drive path", "win", "D:\\repo", true, "C:/temp/sales.csv", "C:/temp/sales.csv"],
    ["a path under the Host's home", "win", "D:\\repo", true, "~/results.csv", "~/results.csv"],
    ["a Windows relative path", "win", "D:\\repo", true, "out/a.txt", "D:/repo/out/a.txt"],
    [
      "a POSIX relative path",
      "pi",
      "/home/sam/repo",
      false,
      "out/a.txt",
      "/home/sam/repo/out/a.txt",
    ],
  ])("%s reaches main as the Host's own path", async (_, hostKey, root, windows, link, path) => {
    reply(hostKey, root, windows, `Wrote [the export](${link}).`);

    expect(await menuOnLink()).toContain("Save a copy to this Mac…");
    await act(async () =>
      fireEvent.click(screen.getByRole("menuitem", { name: "Save a copy to this Mac…" }))
    );

    expect(bridge.sent("files.saveCopy").map((input) => input.path)).toEqual([path]);
  });

  test("a link on this machine's own Host offers no Save a copy", async () => {
    reply("local", "/Users/sam/repo", false, "Wrote [the export](out/a.txt).");

    const labels = await menuOnLink();

    expect(labels).toContain("Open in Editor");
    expect(labels).not.toContain("Save a copy to this Mac…");
  });
});

describe("Copy path and Reveal in file tree from a transcript link (ENG-1676)", () => {
  test.each([
    ["a Windows drive path", "win", "D:\\repo", true, "C:/temp/sales.csv", "C:\\temp\\sales.csv"],
    ["a Windows relative path", "win", "D:\\repo", true, "out/../a.txt", "D:\\repo\\a.txt"],
    ["a path under a POSIX home", "pi", "/srv/repo", false, "~/out.csv", "/home/sam/out.csv"],
    ["a POSIX relative path", "pi", "/srv/repo", false, "out/a.txt", "/srv/repo/out/a.txt"],
  ])("%s is the Host's own absolute path", async (_, hostKey, root, windows, link, path) => {
    reply(hostKey, root, windows, `Wrote [the export](${link}).`);

    await menuOnLink();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Copy path" })));

    expect(bridge.sent("clipboard.write").map((input) => input.text)).toEqual([path]);

    await menuOnLink();
    await act(async () =>
      fireEvent.click(screen.getByRole("menuitem", { name: "Reveal in file tree" }))
    );

    expect(explorerOf(explorerKey(hostKey, "w")).reveal).toBe(path);
  });
});

describe("an image in a reply", () => {
  const settle = () =>
    act(async () => {
      await drained();
    });

  test("offers Save a copy on a remote Host", async () => {
    reply("pi", "/home/sam/repo", false, "![flame](img/flame.png)");
    await settle();

    act(() => screen.getByTestId("image-save-copy").click());

    expect(bridge.sent("files.saveCopy").map((input) => input.path)).toEqual([
      "/home/sam/repo/img/flame.png",
    ]);
  });

  test("offers nothing on this machine's own Host", async () => {
    reply("local", "/Users/sam/repo", false, "![flame](img/flame.png)");
    await settle();

    expect(screen.getByRole("img", { name: "flame" })).not.toBeNull();
    expect(screen.queryByTestId("image-save-copy")).toBeNull();
  });
});
