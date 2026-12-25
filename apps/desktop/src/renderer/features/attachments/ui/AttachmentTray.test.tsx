import "../../../test/dom.testing.ts";
import { AttachmentId, type ConnectionState } from "@polaris/protocol";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { StagedAttachment } from "../../session/state.ts";
import { DraftComposer } from "../../session/ui/DraftComposer.tsx";
import { inHost } from "./host.testing.tsx";

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const staged = (name: string, more: Partial<StagedAttachment> = {}): StagedAttachment => ({
  id: AttachmentId.make(`att-${name}`),
  name,
  mimeType: "text/plain",
  size: 2048,
  hostPath: `/staged/${name}`,
  width: null,
  height: null,
  ...more,
});

const PICK = {
  key: "pick-1",
  selector: "button.add",
  url: "http://localhost:3000/",
  html: "<button>",
};

const text = (value: string) => ({
  size: value.length,
  mimeType: "text/plain",
  content: { kind: "text" as const, text: value },
});

/** The composer over its own draft, as a session or New session page keeps it. */
const mount = (first: ReadonlyArray<StagedAttachment>, state?: ConnectionState) => {
  const escapes: Array<string> = [];
  const draft = createStore(() => ({ attachments: first }));

  const Page = () => {
    const { attachments } = useStore(draft);

    return (
      <DraftComposer
        hostKey="mac"
        harness="claude"
        picker={null}
        value="look at this"
        onChange={() => undefined}
        onSubmit={() => undefined}
        placeholder=""
        canSubmit
        typeToFocus
        onEscape={() => escapes.push("esc")}
        attachments={attachments}
        uploads={[]}
        onRemoveAttachment={(a) =>
          draft.setState((d) => ({ attachments: d.attachments.filter((x) => x !== a) }))
        }
      />
    );
  };

  const app = inHost(<Page />, state);

  render(app.tree);

  return {
    escapes,
    stage: (next: ReadonlyArray<StagedAttachment>) =>
      act(async () => draft.setState({ attachments: next })),
    connect: (next: ConnectionState) => act(async () => app.connect(next)),
  };
};

/** By its `aria-label`: reading every role costs a second a test here. */
const button = (name: string) => screen.getByLabelText(name, { selector: "button" });

const click = (name: string) =>
  act(async () => {
    button(name).focus();
    fireEvent.click(button(name));
  });

const prompt = () => screen.getByTestId("composer-input");

test("a click on a chip opens its file from the composer's host and removes nothing", async () => {
  fake.answerOk("files.read", text("two\nlines"));
  mount([staged("notes.txt"), staged("other.txt")]);
  await click("Open notes.txt");

  const viewer = await screen.findByTestId("attachment-viewer");

  await waitFor(() => expect(viewer.textContent).toContain("two\nlines"));
  expect(viewer.querySelector("h2")?.textContent).toBe("notes.txt");
  expect(fake.sent("files.read").map((r) => [r.hostKey, r.path])).toEqual([
    ["mac", "/staged/notes.txt"],
  ]);
  expect(screen.getAllByTestId("attachment-file")).toHaveLength(2);
});

test("the × removes its file only, opens nothing and hands focus to the prompt", async () => {
  mount([staged("notes.txt"), staged("other.txt")]);
  await click("Remove notes.txt");

  expect(screen.queryByLabelText("Open notes.txt")).toBeNull();
  expect(button("Open other.txt")).toBeTruthy();
  expect(screen.queryByTestId("attachment-viewer")).toBeNull();
  expect(document.activeElement === prompt()).toBe(true);
});

test("no button sits inside another", () => {
  mount([staged("notes.txt"), staged("shot.png", { mimeType: "image/png", pick: PICK })]);
  expect(document.querySelector("button button")).toBeNull();
});

test("esc closes the viewer only: focus returns to the chip and the composer never hears it", async () => {
  fake.answerOk("files.read", text("hello"));
  const { escapes } = mount([staged("notes.txt")]);

  await click("Open notes.txt");
  await screen.findByTestId("attachment-viewer");
  await act(async () => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  });

  await waitFor(() => expect(document.activeElement === button("Open notes.txt")).toBe(true));
  expect(screen.queryByTestId("attachment-viewer")).toBeNull();
  expect(escapes).toEqual([]);
  expect(prompt().textContent).toBe("look at this");
});

test("a file sent while open closes the viewer, and stays closed when a refusal brings it back", async () => {
  fake.answerOk("files.read", text("hello"));
  const file = staged("notes.txt");
  const { stage } = mount([file]);

  await click("Open notes.txt");
  await screen.findByTestId("attachment-viewer");
  await stage([]);
  await waitFor(() => expect(document.activeElement === prompt()).toBe(true));
  expect(screen.queryByTestId("attachment-viewer")).toBeNull();

  await stage([file]);
  expect(button("Open notes.txt")).toBeTruthy();
  expect(screen.queryByTestId("attachment-viewer")).toBeNull();
});

test("another file removed while one is open leaves the viewer up", async () => {
  fake.answerOk("files.read", text("hello"));
  const file = staged("notes.txt");
  const { stage } = mount([file, staged("other.txt")]);

  await click("Open notes.txt");
  await stage([file]);
  expect(screen.getByTestId("attachment-viewer")).toBeTruthy();
});

test("a host that is away says so without being asked, and the file opens once it's back", async () => {
  fake.answerOk("files.read", text("hello"));
  const { connect } = mount([staged("notes.txt")], "offline");

  await click("Open notes.txt");
  const viewer = await screen.findByTestId("attachment-viewer");

  expect(viewer.textContent).toContain("mac is offline");
  expect(fake.sent("files.read")).toHaveLength(0);

  await connect("connected");
  await waitFor(() => expect(viewer.textContent).toContain("hello"));

  // What was read stays readable when the host goes again.
  await connect("reconnecting");
  expect(viewer.textContent).toContain("hello");
  expect(viewer.textContent).not.toContain("Reconnecting");
});

test("a read the connection cut off starts again when the host is back", async () => {
  fake.refuse("files.read", { code: "NotConnected", message: "socket closed" });
  const { connect } = mount([staged("notes.txt")]);

  await click("Open notes.txt");
  const viewer = await screen.findByTestId("attachment-viewer");

  await connect("reconnecting");
  expect(viewer.textContent).toContain("Reconnecting to mac…");

  fake.answerOk("files.read", text("hello"));
  await connect("connected");
  await waitFor(() => expect(viewer.textContent).toContain("hello"));
});

test("a file its host can't read says so, never the host's raw error", async () => {
  fake.refuse("files.read", { code: "Unknown", message: "ENOENT: no such file" });
  mount([staged("notes.txt")]);
  await click("Open notes.txt");
  const viewer = await screen.findByTestId("attachment-viewer");

  await waitFor(() =>
    expect(viewer.textContent).toContain("Couldn't read this file from its host")
  );
  expect(viewer.textContent).not.toContain("ENOENT");
});

test("a file nothing here can show still opens, with its name, type and size", async () => {
  fake.answerOk("files.read", {
    size: 2048,
    mimeType: "application/zip",
    content: { kind: "bytes", bytes: new Uint8Array([0x50, 0x4b, 3, 4]) },
  });
  mount([staged("build.zip", { mimeType: "application/zip" })]);
  await click("Open build.zip");
  const viewer = await screen.findByTestId("attachment-viewer");

  await waitFor(() => expect(viewer.textContent).toContain("No preview for this file"));
  expect(viewer.textContent).toContain("build.zip");
  expect(viewer.textContent).toContain("ZIP file · 2.0 KB");
});

test("a picked element opens its screenshot under its selector; its × removes its note too", async () => {
  fake.refuse("files.read", { code: "Unknown", message: "gone" });
  mount([
    staged("element-add.png", { mimeType: "image/png", width: 80, height: 40, pick: PICK }),
    staged("element-add.md", { mimeType: "text/markdown", pick: PICK }),
  ]);

  await click("Open the picked element button.add");
  const viewer = await screen.findByTestId("attachment-viewer");

  expect(viewer.querySelector("h2")?.textContent).toBe("button.add");
  expect(new Set(fake.sent("files.read").map((r) => r.path))).toEqual(
    new Set(["/staged/element-add.png"])
  );
  await act(async () => {
    fireEvent.click(within(viewer).getByLabelText("Close"));
  });
  await click("Remove the picked element button.add");
  expect(screen.queryByTestId("attachment-pick")).toBeNull();
});

test("a picked element without a screenshot has nothing to open", () => {
  mount([staged("element-add.md", { mimeType: "text/markdown", pick: PICK })]);

  const chip = within(screen.getByTestId("attachment-pick"));

  expect(chip.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
    "Remove the picked element button.add",
  ]);
});
