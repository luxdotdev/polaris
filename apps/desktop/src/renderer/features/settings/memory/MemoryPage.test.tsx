import "../../../test/dom.testing.ts";
import {
  type ForgottenLesson,
  HostId,
  HostInfo,
  type Lesson,
  LessonAuthor,
  LessonId,
  LessonRevision,
  LessonScope,
  SessionId,
  SHARED_MEMORY_CAPABILITY,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView, Result } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { turnRequests } from "../../session/revealTurn.ts";
import { setUserAccess, userAccess } from "../../userAccess/store.ts";
import { MemoryPage } from "./MemoryPage.tsx";

const workspaceId = WorkspaceId.make("fixture-workspace");

const another = WorkspaceId.make("other-workspace");

const sourceTurn = {
  sessionId: SessionId.make("session-fixture"),
  turnId: TurnId.make("turn-fixture"),
};

const at = "2026-12-01T12:00:00.000Z";

const lesson: Lesson = {
  id: LessonId.make("L-1"),
  scope: LessonScope.cases.Workspace.make({ workspaceId }),
  title: "Use the miniature ledger",
  body: "Run the fixture check with the short sample.",
  sourceTurn,
  revision: LessonRevision.make(2),
  createdAt: at,
  updatedAt: at,
  updatedBy: LessonAuthor.cases.Agent.make({ sessionId: sourceTurn.sessionId }),
  protection: "ordinary",
};

const newer: Lesson = {
  ...lesson,
  revision: LessonRevision.make(3),
  body: "Use the synthetic ledger only.",
};

const { body: _workspaceBody, ...summary } = lesson;

const hostSummary = {
  ...summary,
  id: LessonId.make("L-2"),
  title: "Check fixture timestamps",
  scope: LessonScope.cases.Host.make({}),
};

const hostLater = { ...hostSummary, id: LessonId.make("L-3"), title: "Align fixture labels" };

const brief = "# MEMORY.md\n\n- Use the miniature ledger.\n";

const held = { standing: "held", code: null, enrolled: [], requests: [] } as const;

const fixtureHost = (
  key: string,
  epoch = 1,
  state: HostView["status"]["state"] = "connected"
): HostView => {
  const base = hostView(key, state);

  return {
    ...base,
    status: {
      ...base.status,
      epoch,
      capabilities: [SHARED_MEMORY_CAPABILITY],
      host: HostInfo.make({
        hostId: HostId.make(key),
        hostname: key,
        platform: "darwin-arm64",
        daemonVersion: "test",
        homeDir: "/fixture",
        startedAt: at,
      }),
    },
  };
};

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
  setUserAccess("mac", held);
  setUserAccess("studio", held);
  fake.answerOk("memory.enabled", true);
  fake.answer("memory.search", ({ workspaceId: id }) => ({
    ok: true,
    value: {
      lessons: id === workspaceId ? [hostSummary, hostLater, summary] : [hostSummary, hostLater],
      truncated: false,
    },
  }));
  fake.answerOk("memory.preview", { markdown: brief });
  fake.answerOk("memory.read", lesson);
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  userAccess.setState({}, true);
  turnRequests.setState({ pending: null });
});

const mount = async (hosts = [fixtureHost("mac")]) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts,
    hostsListed: true,
    hostModels: {
      mac: hostModel([
        {
          id: workspaceId,
          name: "Fixture ledger",
          sessions: [{ id: sourceTurn.sessionId, state: "idle", title: "Seed fixture" }],
        },
        { id: another, name: "Other workspace" },
      ]),
      studio: hostModel([{ id: workspaceId, name: "Same id on another host" }]),
    },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });

  if (hosts.some((h) => h.key === "mac"))
    navigation.actions.selectWorkspace({ hostKey: "mac", workspaceId });
  navigation.actions.openSettings("memory");
  render(
    <AppProvider
      value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
    >
      <MemoryPage />
    </AppProvider>
  );
  await act(async () => undefined);

  return { store, navigation };
};

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });

const click = (name: string | RegExp) =>
  act(async () => {
    fireEvent.click(button(name));
  });

const choose = async (
  label: string,
  option: string,
  kind: "option" | "menuitemradio" = "option"
) => {
  const picker = kind === "option" ? screen.getByRole("combobox", { name: label }) : button(label);

  await act(async () => {
    fireEvent.keyDown(picker, { key: "ArrowDown" });
  });
  await act(async () => {
    fireEvent.keyDown(screen.getByRole(kind, { name: option }), { key: "Enter" });
  });
};

const openLesson = () => click(/Use the miniature ledger/);

const readPreview = () => screen.getByLabelText("Generated MEMORY.md").textContent;

const editLesson = async () => {
  await openLesson();
  await click("Edit");
  fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
    target: { value: "Updated synthetic guidance" },
  });
};

test("scopes the visible file navigator, shows exact Markdown, and opens the visible source turn", async () => {
  const { navigation } = await mount();

  expect(readPreview()).toBe(brief);
  expect(screen.getByRole("combobox", { name: "Workspace" }).textContent).toBe("Fixture ledger");
  expect(screen.getByRole("heading", { name: "Host-wide lessons" }).textContent).toBe(
    "Host-wide lessons"
  );
  expect(screen.getByRole("heading", { name: "Workspace lessons" }).textContent).toBe(
    "Workspace lessons"
  );
  await openLesson();
  expect(screen.getByText(lesson.body)).not.toBeNull();
  expect(screen.getByText(/Last saved by Seed fixture/).querySelector("time")?.dateTime).toBe(at);
  await click("Open source turn");
  expect(navigation.current().sessionId).toBe(sourceTurn.sessionId);
  expect(navigation.current().settings).toBeNull();
  expect(turnRequests.getState().pending).toEqual({ hostKey: "mac", ...sourceTurn });
});

test("find, sort and workspace selection use the bounded query and show scoped empty states", async () => {
  await mount();
  await choose("Sort lessons", "Title A–Z");
  expect(
    within(screen.getByRole("navigation", { name: "Memory files" }))
      .getAllByRole("button")
      .map((el) => el.textContent)
  ).toEqual([
    "MEMORY.mdGenerated brief",
    "Align fixture labelsL-3",
    "Check fixture timestampsL-2",
    "Use the miniature ledgerL-1",
  ]);
  await choose("Workspace", "Host only");
  expect(screen.queryByText(lesson.title)).toBeNull();
  expect(fake.sent("memory.preview").at(-1)?.workspaceId).toBeNull();
  fake.answerOk("memory.search", { lessons: [], truncated: false });
  fireEvent.change(screen.getByRole("searchbox", { name: "Find lessons" }), {
    target: { value: "  missing fixture  " },
  });
  expect(await screen.findByText("No lessons match this search.")).not.toBeNull();
  expect(fake.sent("memory.search").at(-1)).toMatchObject({
    hostKey: "mac",
    workspaceId: null,
    query: "missing fixture",
    limit: 20,
  });
});

test("setting starts off and requests no lesson or preview until the selected host opts in", async () => {
  fake.answerOk("memory.enabled", false);
  fake.answer("memory.setEnabled", ({ enabled }) => {
    fake.answerOk("memory.enabled", enabled);

    return { ok: true, value: enabled };
  });
  await mount();
  const toggle = screen.getByRole("switch", { name: "Shared memory on this host" });

  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(
    screen.getByText(
      /Agent sessions that receive saved lessons can’t be shared, even after you turn the pilot off/
    )
  ).not.toBeNull();
  expect(fake.sent("memory.search")).toEqual([]);
  expect(fake.sent("memory.preview")).toEqual([]);
  await act(async () => {
    fireEvent.click(toggle);
  });
  expect(fake.sent("memory.setEnabled")).toEqual([
    { hostKey: "mac", hostId: HostId.make("mac"), epoch: 1, enabled: true },
  ]);
  expect(readPreview()).toBe(brief);
  await act(async () => {
    fireEvent.click(toggle);
  });
  expect(screen.queryByLabelText("Generated MEMORY.md")).toBeNull();
});

test("a conflicting edit never advances its own revision; reload before saving or forgetting", async () => {
  fake.refuse("memory.revise", { code: "memory.conflict", message: "PRIVATE_OTHER_VALUE" });
  await mount();
  await editLesson();
  await click("Save lesson");
  expect(fake.sent("memory.revise")).toEqual([
    expect.objectContaining({
      hostKey: "mac",
      hostId: HostId.make("mac"),
      epoch: 1,
      id: lesson.id,
      expectedRevision: 2,
      title: "Updated synthetic guidance",
      body: lesson.body,
    }),
  ]);
  expect(screen.getByRole("alert").textContent).toContain("This lesson changed.");
  expect(screen.queryByText("PRIVATE_OTHER_VALUE")).toBeNull();
  expect(button("Save lesson").disabled).toBe(true);
  await click("Cancel");
  expect(button("Forget…").disabled).toBe(true);
  fake.answerOk("memory.read", newer);
  await click("Reload lesson");
  expect(screen.getByText(newer.body)).not.toBeNull();
  expect(button("Forget…").disabled).toBe(false);
});

test("confirmed forget sends the visible revision and removes the lesson from both files", async () => {
  fake.answer("memory.forget", ({ id }) => {
    fake.answerOk("memory.search", { lessons: [hostSummary], truncated: false });
    fake.answerOk("memory.preview", { markdown: "# MEMORY.md\n\n- Check fixture timestamps.\n" });

    return { ok: true, value: { id, revision: LessonRevision.make(3) } };
  });
  await mount();
  await openLesson();
  await click("Forget…");
  expect(fake.sent("memory.forget")).toEqual([]);
  expect(screen.getByText(/won’t erase prior turns/)).not.toBeNull();
  await click("Forget lesson");
  expect(fake.sent("memory.forget")).toEqual([
    expect.objectContaining({
      hostKey: "mac",
      hostId: HostId.make("mac"),
      epoch: 1,
      id: lesson.id,
      expectedRevision: 2,
    }),
  ]);
  expect(screen.queryByText(lesson.title)).toBeNull();
  expect(readPreview()).toContain("Check fixture timestamps.");
});

test("reconnecting keeps the current view read-only, cancels forget confirmation and revalidates on a new epoch", async () => {
  const { store } = await mount();

  await openLesson();
  await click("Forget…");
  act(() => store.setState({ hosts: [fixtureHost("mac", 1, "reconnecting")] }));
  expect(screen.getByText(lesson.body)).not.toBeNull();
  expect(screen.getByText(/read-only until mac reconnects/)).not.toBeNull();
  expect(button("Forget…").disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "Forget lesson" })).toBeNull();
  expect(fake.sent("memory.forget")).toEqual([]);
  fake.answerOk("memory.preview", { markdown: "Fresh private brief" });
  await act(async () => store.setState({ hosts: [fixtureHost("mac", 2)] }));
  expect(fake.sent("memory.enabled").at(-1)).toEqual({
    hostKey: "mac",
    hostId: HostId.make("mac"),
    epoch: 2,
  });
  expect(fake.sent("memory.read").at(-1)?.epoch).toBe(2);
  expect(screen.getByText(lesson.body)).not.toBeNull();
  await click(/MEMORY\.md/);
  expect(readPreview()).toBe("Fresh private brief");
});

test("late private replies cannot replace the new host's view, and revoked access clears it", async () => {
  const privatePreview = Promise.withResolvers<Result<{ markdown: string }>>();

  fake.answer("memory.preview", ({ hostKey }) =>
    hostKey === "mac"
      ? privatePreview.promise
      : { ok: true, value: { markdown: "Studio's different brief" } }
  );
  await mount([fixtureHost("mac"), fixtureHost("studio")]);
  expect(screen.getByText("Generating preview…")).not.toBeNull();
  await choose("Host: mac", "studio", "menuitemradio");
  expect(readPreview()).toBe("Studio's different brief");
  expect(fake.sent("memory.preview").at(-1)).toEqual({
    hostKey: "studio",
    hostId: HostId.make("studio"),
    epoch: 1,
    workspaceId: null,
  });
  await act(async () =>
    privatePreview.resolve({ ok: true, value: { markdown: "Old host private lesson" } })
  );
  expect(readPreview()).toBe("Studio's different brief");
  expect(screen.queryByText("Old host private lesson")).toBeNull();
  act(() => setUserAccess("studio", { ...held, standing: "none" }));
  expect(screen.queryByLabelText("Generated MEMORY.md")).toBeNull();
  expect(screen.getByText(/needs user access on studio/)).not.toBeNull();
});

test("preview failures can be retried without showing transport details, and empty is not an error", async () => {
  fake.refuse("memory.preview", { code: "memory.storage", message: "PRIVATE_PATH" });
  await mount();
  expect(screen.getByRole("alert").textContent).toContain(
    "The host couldn’t complete the request."
  );
  expect(screen.queryByText("PRIVATE_PATH")).toBeNull();
  fake.answerOk("memory.preview", { markdown: "" });
  await click("Retry");
  expect(screen.getByText("The startup brief is empty.")).not.toBeNull();
});

test("a connected Daemon without the pilot capability doesn't load memory settings or files", async () => {
  const mac = fixtureHost("mac");

  await mount([{ ...mac, status: { ...mac.status, capabilities: ["settings"] } }]);
  expect(screen.getByText("Shared memory needs a newer daemon on mac.").textContent).toContain(
    "newer daemon"
  );
  expect(fake.methods()).toEqual([]);
});

test("a late forget refreshes the files without replacing another lesson's draft", async () => {
  const pending = Promise.withResolvers<Result<ForgottenLesson>>();
  const other = { ...hostSummary, body: "Second synthetic lesson body" };

  fake.answer("memory.forget", () => pending.promise);
  fake.answer("memory.read", ({ id }) => ({ ok: true, value: id === lesson.id ? lesson : other }));
  await mount();
  await openLesson();
  await click("Forget…");
  await click("Forget lesson");
  await click(/Check fixture timestamps/);
  await click("Edit");
  const draft = screen.getByRole("textbox", { name: "Title" });

  fireEvent.change(draft, { target: { value: "Keep this unsaved draft" } });
  fake.answerOk("memory.search", { lessons: [hostSummary], truncated: false });
  await act(async () =>
    pending.resolve({ ok: true, value: { id: lesson.id, revision: LessonRevision.make(3) } })
  );
  expect(screen.queryByRole("button", { name: /Use the miniature ledger/ })).toBeNull();
  expect(document.activeElement === draft).toBe(true);
  expect(draft).toHaveProperty("value", "Keep this unsaved draft");
  expect(screen.getByRole("heading", { name: hostSummary.title }).textContent).toBe(
    hostSummary.title
  );
});

test("a write denied by the Daemon hides all memory before the user-access feed updates", async () => {
  fake.refuse("memory.revise", { code: "UserAccessRequired", message: "Denied" });
  const { store } = await mount();

  await editLesson();
  await click("Save lesson");
  expect(screen.queryByRole("navigation", { name: "Memory files" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
  expect(screen.getByRole("switch", { name: "Shared memory on this host" })).toHaveProperty(
    "disabled",
    true
  );
  expect(screen.getByRole("alert").textContent).toContain("Reconnect");
  await act(async () => store.setState({ hosts: [fixtureHost("mac", 2)] }));
  expect(readPreview()).toBe(brief);
});

test("a denied preview also hides the lesson list, not just the preview", async () => {
  fake.refuse("memory.preview", { code: "UserAccessRequired", message: "Denied" });
  await mount();

  expect(screen.queryByRole("navigation", { name: "Memory files" })).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("Reconnect");
});

test("Edit focuses the title field and Cancel returns focus to Edit", async () => {
  await mount();
  await openLesson();
  button("Edit").focus();
  await click("Edit");
  expect(document.activeElement === screen.getByRole("textbox", { name: "Title" })).toBe(true);
  button("Cancel").focus();
  await click("Cancel");
  expect(document.activeElement === button("Edit")).toBe(true);
});

test("Retry on a failed lesson read keeps the search and the picked lesson, and doesn't re-read the setting", async () => {
  fake.refuse("memory.read", { code: "memory.storage", message: "PRIVATE_PATH" });
  await mount();
  await openLesson();
  fireEvent.change(screen.getByRole("searchbox", { name: "Find lessons" }), {
    target: { value: "ledger" },
  });
  const settingReads = fake.sent("memory.enabled").length;

  fake.answerOk("memory.read", lesson);
  await click("Retry");
  expect(screen.getByText(lesson.body)).not.toBeNull();
  expect(screen.getByRole("searchbox", { name: "Find lessons" })).toHaveProperty("value", "ledger");
  expect(fake.sent("memory.enabled")).toHaveLength(settingReads);
});

test("while the setting is read again the files stay in place with the picked lesson", async () => {
  const pending = Promise.withResolvers<Result<boolean>>();

  fake.answerOk("memory.setEnabled", false);
  await mount();
  await openLesson();
  fake.answer("memory.enabled", () => pending.promise);
  await act(async () =>
    fireEvent.click(screen.getByRole("switch", { name: "Shared memory on this host" }))
  );
  expect(screen.getByRole("navigation", { name: "Memory files" })).not.toBeNull();
  expect(screen.getByText(lesson.body)).not.toBeNull();
  await act(async () => pending.resolve({ ok: true, value: false }));
  expect(screen.queryByRole("navigation", { name: "Memory files" })).toBeNull();
});

test("a search whose lessons all sit outside both groups says nothing matches", async () => {
  await mount();
  fake.answerOk("memory.search", {
    lessons: [{ ...summary, scope: LessonScope.cases.Workspace.make({ workspaceId: another }) }],
    truncated: false,
  });
  fireEvent.change(screen.getByRole("searchbox", { name: "Find lessons" }), {
    target: { value: "ledger" },
  });
  expect(await screen.findByText("No lessons match this search.")).not.toBeNull();
});

test("offline with no last view says nothing loaded, never 'the last loaded view'", async () => {
  fake.answerOk("memory.enabled", false);
  const { store } = await mount();

  await act(async () => store.setState({ hosts: [fixtureHost("mac", 1, "reconnecting")] }));
  expect(screen.queryByText(/Only the last loaded view is available/)).toBeNull();
  expect(screen.getByText(/read-only until mac reconnects/)).not.toBeNull();
});

test("while the switch saves, the files neither read nor change Workspace", async () => {
  const saving = Promise.withResolvers<Result<boolean>>();

  fake.answer("memory.setEnabled", () => saving.promise);
  await mount();
  await act(async () =>
    fireEvent.click(screen.getByRole("switch", { name: "Shared memory on this host" }))
  );

  expect(screen.getByRole("combobox", { name: "Workspace" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("searchbox", { name: "Find lessons" }).hasAttribute("disabled")).toBe(
    true
  );
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  await act(async () => saving.resolve({ ok: true, value: false }));
});

test("a failed write doesn't come back after a reconnect, and never shows beside a failed read", async () => {
  fake.refuse("memory.setEnabled", { code: "Internal", message: "synthetic failure" });
  const { store } = await mount();

  await act(async () =>
    fireEvent.click(screen.getByRole("switch", { name: "Shared memory on this host" }))
  );
  expect(screen.getByRole("alert").textContent).toContain("couldn’t complete");
  fake.refuse("memory.enabled", { code: "NotConnected", message: "gone" });
  await act(async () => store.setState({ hosts: [fixtureHost("mac", 2)] }));

  expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual([
    "Couldn’t reach the host. Refresh before trying again.",
  ]);
  fake.answerOk("memory.enabled", true);
  await click("Retry");

  expect(screen.queryByRole("alert")).toBeNull();
});

test("a Host that refused this app says so, not that it is offline", async () => {
  fake.refuse("memory.preview", { code: "UserAccessRequired", message: "Denied" });
  const { store } = await mount();

  await act(async () => store.setState({ hosts: [fixtureHost("mac", 1, "reconnecting")] }));

  expect(screen.getByRole("alert").textContent).toContain("Reconnect");
  expect(screen.queryByText(/^mac · /)).toBeNull();
});

test("a failed write is about its connection: a reconnect reads the setting without it", async () => {
  fake.refuse("memory.setEnabled", { code: "Internal", message: "synthetic failure" });
  const { store } = await mount();

  await act(async () =>
    fireEvent.click(screen.getByRole("switch", { name: "Shared memory on this host" }))
  );
  expect(screen.getByRole("alert").textContent).toContain("couldn’t complete");
  await act(async () => store.setState({ hosts: [fixtureHost("mac", 1, "reconnecting")] }));
  await act(async () => store.setState({ hosts: [fixtureHost("mac", 2)] }));

  expect(screen.queryByText(/couldn’t complete/)).toBeNull();
});
