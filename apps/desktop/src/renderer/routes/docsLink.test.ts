import "../test/dom.testing.ts";
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  AttachmentId,
  type Command,
  HostId,
  HostInfo,
  SessionId,
  WorkspaceId,
} from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import type { PolarisApi } from "../../shared/api.ts";
import { Commands } from "../commands.ts";
import { createEnsureWorkspace, type Ensured } from "../features/onboarding/ensureWorkspace.ts";
import { patchSessionUi, useSessionUi, uiKey } from "../features/session/state.ts";
import { initialState, type AppState } from "../store/store.ts";
import { createDocsLinkOpener } from "./docsLink.ts";
import { hostModel, hostView } from "./fixtures.testing.ts";
import { createNavigation, disposeNavigations } from "./navigation.testing.ts";

afterEach(() => {
  cleanup();
  disposeNavigations();
});

let count = 0;

const setup = () => {
  const hostKey = `docs-${++count}`;
  const host = hostView(hostKey);

  const app = createStore<AppState>(() => ({
    ...initialState,
    hosts: [
      {
        ...host,
        status: {
          ...host.status,
          host: new HostInfo({
            hostId: HostId.make(hostKey),
            hostname: hostKey,
            platform: "darwin",
            daemonVersion: "0.12.3",
            homeDir: "/code/home",
            startedAt: "2026-12-04T00:00:00Z",
          }),
        },
      },
    ],
    hostModels: { [hostKey]: hostModel([{ id: "project" }]) },
  }));

  const navigation = createNavigation({ app, storage: null });
  navigation.actions.selectWorkspace({ hostKey, workspaceId: WorkspaceId.make("project") });
  const messages: string[] = [];

  const message = (text: string) => {
    messages.push(text);
  };

  return { hostKey, app, navigation, messages, message };
};

test("a docs link registers home and fills the composer without starting a session", async () => {
  const h = setup();
  const commands: Command[] = [];

  const api: Pick<PolarisApi, "request"> = {
    request: (method, input) => {
      if (method !== "dispatch" || !("command" in input) || !("hostKey" in input))
        throw new Error(`unexpected ${method}`);
      commands.push(input.command);
      h.app.setState({
        hostModels: { [h.hostKey]: hostModel([{ id: "project" }, { id: "home" }]) },
      });

      // SAFETY: this boundary fake only serves dispatch, whose result is a sequence.
      return Promise.resolve({ ok: true, value: { sequence: 2 } } as never);
    },
  };

  const open = createDocsLinkOpener(
    h.navigation,
    (hostKey) => createEnsureWorkspace({ api, store: h.app })(hostKey, { homeOnly: true }),
    h.message
  );

  const view = renderHook(() => useSessionUi(uiKey(h.hostKey, "new:home")));

  await act(() => open("install", h.hostKey, () => true));
  expect(commands).toEqual([Commands.RegisterWorkspace({ path: "/code/home", name: "home" })]);
  expect(h.navigation.current()).toMatchObject({
    hostKey: h.hostKey,
    workspaceId: "home",
    pane: "new-session",
    mode: "orchestrate",
    sessionId: null,
  });
  expect(view.result.current.draft).toBe(
    "I have a question about the Polaris docs page 'Install Polaris' (https://polaris.lux.dev/docs/install.md): "
  );
  expect(view.result.current.docsPrefill?.title).toBe("Install Polaris");
  expect(view.result.current.attachments).toEqual([]);
  expect(h.messages).toEqual([]);
});

test.each(["newer-link", "navigation", "a shared session"])(
  "a late home lookup respects %s",
  async (reason) => {
    const h = setup();
    const { promise: home, resolve: complete } = Promise.withResolvers<Ensured>();

    const open = createDocsLinkOpener(h.navigation, () => home, h.message);
    let current = true;
    const pending = open("install", h.hostKey, () => current);

    if (reason === "newer-link") current = false;
    else if (reason === "navigation") h.navigation.actions.openSettings("hosts");
    else {
      h.app.setState({ sharedHosts: [{ ...hostView("shared:friend"), shared: true }] });
      h.navigation.actions.selectSession({
        hostKey: "shared:friend",
        sessionId: SessionId.make("theirs"),
      });
    }

    const before = h.navigation.store.getState();

    complete({ ok: true, workspaceId: WorkspaceId.make("home") });
    await pending;
    expect(h.navigation.store.getState()).toBe(before);
  }
);

test("a failed home registration is visible and leaves navigation alone", async () => {
  const h = setup();
  const before = h.navigation.store.getState();

  const open = createDocsLinkOpener(
    h.navigation,
    () => Promise.resolve({ ok: false, reason: "Host disconnected" }),
    h.message
  );

  await open("install", h.hostKey, () => true);
  expect(h.messages).toEqual(["Host disconnected"]);
  expect(h.navigation.store.getState()).toBe(before);
});

test("a feed-driven top bar update during home registration still opens the draft", async () => {
  const h = setup();
  h.navigation.store.setState({ topBar: "hidden" });

  const open = createDocsLinkOpener(
    h.navigation,
    () => {
      h.app.setState({ hostModels: { [h.hostKey]: hostModel([{ id: "home" }]) } });

      return Promise.resolve({ ok: true, workspaceId: WorkspaceId.make("home") });
    },
    h.message
  );

  await open("install", h.hostKey, () => true);
  expect(h.navigation.store.getState().topBar).toBe("workspaces");
  expect(h.navigation.current()).toMatchObject({ workspaceId: "home", pane: "new-session" });
});

test.each(["typed", "edited-docs"])(
  "a docs link preserves a %s draft and its attachments",
  async (kind) => {
    const h = setup();
    const key = uiKey(h.hostKey, "new:home");

    const open = createDocsLinkOpener(
      h.navigation,
      () => Promise.resolve({ ok: true, workspaceId: WorkspaceId.make("home") }),
      h.message
    );

    const view = renderHook(() => useSessionUi(key));

    await act(() => open("install", h.hostKey, () => true));
    const previous = view.result.current.docsPrefill;

    const draft =
      kind === "typed" ? "Review my changes" : `${view.result.current.draft}How do I install?`;

    const attachment = {
      id: AttachmentId.make("a1"),
      name: "notes.txt",
      mimeType: "text/plain",
      size: 10,
      hostPath: "/tmp/notes.txt",
      width: null,
      height: null,
    };

    act(() => patchSessionUi(key, () => ({ draft, attachments: [attachment] })));
    await act(() => open("tldr", h.hostKey, () => true));
    expect(view.result.current.draft).toBe(draft);
    expect(view.result.current.attachments).toEqual([attachment]);
    expect(view.result.current.docsPrefill).toBe(previous);
    expect(view.result.current.docsNotice).toBe(
      "Kept your draft. Clear it to ask about Polaris in two minutes."
    );
  }
);

test("an untouched docs prefill can change pages while keeping attachments", async () => {
  const h = setup();
  const key = uiKey(h.hostKey, "new:home");

  const open = createDocsLinkOpener(
    h.navigation,
    () => Promise.resolve({ ok: true, workspaceId: WorkspaceId.make("home") }),
    h.message
  );

  const view = renderHook(() => useSessionUi(key));

  await act(() => open("install", h.hostKey, () => true));
  act(() =>
    patchSessionUi(key, () => ({
      attachments: [
        {
          id: AttachmentId.make("a1"),
          name: "notes.txt",
          mimeType: "text/plain",
          size: 10,
          hostPath: "/tmp/notes.txt",
          width: null,
          height: null,
        },
      ],
    }))
  );
  await act(() => open("tldr", h.hostKey, () => true));
  expect(view.result.current.draft).toBe(
    "I have a question about the Polaris docs page 'Polaris in two minutes' (https://polaris.lux.dev/docs/tldr.md): "
  );
  expect(view.result.current.attachments.map((a) => a.name)).toEqual(["notes.txt"]);
  expect(view.result.current.docsNotice).toBeNull();
});
