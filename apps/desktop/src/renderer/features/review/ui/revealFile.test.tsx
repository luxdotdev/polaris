/** A file picked in Mission Control is brought into view in the real CodeView (ENG-1370). */
import "../../../test/dom.testing.ts";
import { TurnId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { ChangedFileItem } from "../../mission-control/model/types.ts";
import { openItem } from "../../mission-control/ui/open.ts";
import { SESSION, sessionModel } from "../preview/fixtures.ts";
import { reveals } from "../model/reveal.ts";
import { SessionReview } from "./SessionReview.tsx";

const VIEWPORT = 600;

const TURN = TurnId.make("t22");

const lines = (mark: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${mark}line ${i}\n`).join("");

/** Far taller than the viewport and Pierre's overscan, so what follows it isn't drawn at first. */
const TALL = `diff --git a/src/a.ts b/src/a.ts
new file mode 100644
index 0000000..2222222
--- /dev/null
+++ b/src/a.ts
@@ -0,0 +1,900 @@
${lines("+", 900)}`;

const DELETED = `diff --git a/src/gone.ts b/src/gone.ts
deleted file mode 100644
index 1111111..0000000
--- a/src/gone.ts
+++ /dev/null
@@ -1,60 +0,0 @@
${lines("-", 60)}`;

const LATE = `diff --git a/src/late.ts b/src/late.ts
index 1111111..2222222 100644
--- a/src/late.ts
+++ b/src/late.ts
@@ -50,2 +50,2 @@
-old
+new
 same
`;

const RENAMED = `diff --git a/src/was.ts b/src/moved.ts
similarity index 100%
rename from src/was.ts
rename to src/moved.ts
`;

/** happy-dom has no layout: every element gets the viewport's box, and the page its own height. */
const BOX = {
  getBoundingClientRect: { value: () => new DOMRect(0, 0, 900, VIEWPORT) },
  clientHeight: { get: () => VIEWPORT },
  clientWidth: { get: () => 900 },
  scrollHeight: { get: () => 1_000_000 },
};

const real = new Map<string, PropertyDescriptor | undefined>();

beforeAll(() => {
  for (const [name, box] of Object.entries(BOX)) {
    real.set(name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...box });
  }
});

afterAll(() => {
  for (const [name, was] of real) {
    if (was === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
    else Object.defineProperty(HTMLElement.prototype, name, was);
  }
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  reveals.clear();
});

const openReview = async (patch: string) => {
  const bridge = installFakeBridge();

  bridge.answer("git.diff", () => ({
    ok: true,
    value: { bytes: new TextEncoder().encode(patch), files: 2, fileIndex: [] },
  }));

  const app = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView("local")],
    sessions: { [sessionKey("local", SESSION.id)]: sessionModel() },
  }));

  const connection: Connection = {
    store: app,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app, storage: null });
  const commands = createCommandRegistry({ platform: "mac" });

  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <AppProvider value={{ connection, navigation, commands }}>
      <TooltipProvider>{children}</TooltipProvider>
    </AppProvider>
  );

  const subject = {
    kind: "session",
    hostKey: "local",
    sessionId: SESSION.id,
    turnId: TURN,
  } as const;

  render(<SessionReview subject={subject} />, { wrapper });
  await waitFor(() => expect(screen.getByTestId("review-diff").dataset.complete).toBe(""));

  return navigation.actions;
};

/** Whether the diff has drawn this file; Pierre draws only the ones near the viewport. */
const drawn = (path: string) =>
  screen.queryAllByTestId("review-file").some((el) => el.textContent.includes(path));

const picked = (path: string): ChangedFileItem => ({
  kind: "changed-file",
  id: path,
  title: path,
  aliases: [path],
  hostKey: "local",
  sessionId: SESSION.id,
  turnId: TURN,
  number: 23,
  path,
});

test.each([
  ["a deleted file", "gone.ts", DELETED],
  ["a file only renamed", "moved.ts", RENAMED],
  ["a file whose first hunk is at line 50", "late.ts", LATE],
])("%s picked in Mission Control is scrolled into view", async (_, name, patch) => {
  const actions = await openReview(TALL + patch);
  await waitFor(() => expect(drawn("a.ts")).toBe(true));
  expect(drawn(name)).toBe(false);

  act(() => openItem(picked(`src/${name}`), false, { actions, hosts: [] }));
  await waitFor(() => expect(drawn(name)).toBe(true), { timeout: 3000 });
});
