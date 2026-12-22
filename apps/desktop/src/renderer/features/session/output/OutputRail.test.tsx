import "../../../test/dom.testing.ts";
// Loaded first, as the app does: the rail alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import {
  GitStatusEntry,
  PullRequestRef,
  RepoRef,
  Sequence,
  SessionId,
  TurnId,
  TurnPage,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { createStore, type StoreApi } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { session as sessionFixture, turnWith } from "../../../store/fixtures.testing.ts";
import { asPlain, type SessionData } from "../../../store/plain.ts";
import type { SessionModel, TurnView } from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { ConnectionStatusView } from "../../../../shared/api.ts";
import { SessionOutput } from "../ui/SessionOutput.tsx";
import { useOutputOpen } from "./open.ts";
import { OutputRail } from "./OutputRail.tsx";
import { uiKey } from "../state.ts";
import { drained } from "../drain.testing.ts";

afterEach(() => {
  setSystemTime();
  cleanup();
  standInBridge(null);
});

const sessionId = SessionId.make("s1");

const turnOf = (index: number): TurnView => ({
  turn: turnWith({
    id: TurnId.make(`t${index}`),
    index,
    status: "completed",
    checkpointBefore: `refs/polaris/checkpoints/s1/t${index}/before`,
  }),
  items: [],
  live: new Map(),
  subagents: [],
});

/** `count` files, each with `lines` added lines. */
const patchOf = (count: number, lines = 3) =>
  Array.from({ length: count }, (_, i) => {
    const added = Array.from({ length: lines }, (__, l) => `+line ${l}`).join("\n");

    return `diff --git a/src/f${i}.ts b/src/f${i}.ts
--- a/src/f${i}.ts
+++ b/src/f${i}.ts
@@ -1 +1,${lines + 1} @@
 keep
${added}
`;
  }).join("");

const modelOf = (session: Partial<SessionData> = {}, turns = [turnOf(0)]): SessionModel => ({
  // SAFETY: any positive sequence stands for a synchronized feed here.
  sequence: 1 as SessionModel["sequence"],
  synchronized: true,
  session: { ...asPlain(sessionFixture), state: "idle", ...session },
  turns,
  pendingApprovals: [],
  comments: [],
});

/** The Output lane as `OutputLane` draws it: the rail while closed, else the panel. */
const Lane = ({ hostKey }: { readonly hostKey: string }) =>
  useOutputOpen(uiKey(hostKey, sessionId)) ? (
    <SessionOutput hostKey={hostKey} sessionId={sessionId} />
  ) : (
    <OutputRail hostKey={hostKey} sessionId={sessionId} />
  );

let hosts = 0;

interface MountOptions {
  readonly files?: number;
  readonly model?: SessionModel;
  readonly status?: Partial<ConnectionStatusView>;
}

const mount = ({ files = 3, model = modelOf(), status = {} }: MountOptions = {}) => {
  hosts += 1;
  const hostKey = `rail-host-${hosts}`;
  const bridge = installFakeBridge();
  const bytes = new TextEncoder().encode(patchOf(files));

  bridge.answer("git.diff", () => ({ ok: true, value: { bytes, files: 0, fileIndex: [] } }));
  bridge.answerOk("git.status", {
    branch: "lucas/eng-978-a-very-long-branch-name-that-cannot-fit",
    head: "abc",
    ahead: 3,
    behind: 0,
    entries: [],
  });

  const view = hostView(hostKey);
  const capabilities: ConnectionStatusView["capabilities"] = ["git.diff-turns"];

  const store: StoreApi<AppState> = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, capabilities, ...status } }],
    hostModels: { [hostKey]: hostModel([{ id: "w1", sessions: [{ id: "s1", state: "idle" }] }]) },
    sessions: { [sessionKey(hostKey, sessionId)]: model },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const screen = render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <Lane hostKey={hostKey} />
      </TooltipProvider>
    </AppProvider>
  );

  return { screen, key: uiKey(hostKey, sessionId), store, hostKey, bridge };
};

const settle = () => act(drained);

const KEYS = ["offsetWidth", "offsetHeight", "clientHeight", "scrollHeight"] as const;

/** happy-dom has no layout: a 400px list of 28px rows, and the offsets the list scrolls to. */
const useLayout = () => {
  const saved = KEYS.map(
    (key) => [key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)] as const
  );

  const scrolled: number[] = [];
  const scrollTo = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTo");

  beforeAll(() => {
    for (const key of KEYS)
      Object.defineProperty(HTMLElement.prototype, key, {
        configurable: true,
        get(this: HTMLElement) {
          if (key === "offsetWidth") return 600;

          if (key === "scrollHeight") return 100_000;

          return this.hasAttribute("data-index") ? 28 : 400;
        },
      });
    Object.defineProperty(Element.prototype, "scrollTo", {
      configurable: true,
      value(this: Element, options?: ScrollToOptions) {
        if (this.getAttribute("data-testid") === "diff") scrolled.push(options?.top ?? 0);
      },
    });
  });

  afterAll(() => {
    for (const [key, descriptor] of saved)
      if (descriptor === undefined) Reflect.deleteProperty(HTMLElement.prototype, key);
      else Object.defineProperty(HTMLElement.prototype, key, descriptor);

    if (scrollTo === undefined) Reflect.deleteProperty(Element.prototype, "scrollTo");
    else Object.defineProperty(Element.prototype, "scrollTo", scrollTo);
  });

  return scrolled;
};

const paths = (screen: ReturnType<typeof render>) =>
  screen.queryAllByTestId("rail-file").map((row) => row.getAttribute("title"));

describe("Changes", () => {
  test("lists every file when five or fewer changed, with no “and N more”", async () => {
    const { screen } = mount({ files: 5 });

    await settle();

    expect(paths(screen)).toEqual([0, 1, 2, 3, 4].map((i) => `src/f${i}.ts`));
    expect(screen.queryByTestId("rail-more")).toBeNull();
    expect(screen.getByTestId("output-rail-changes").textContent).toBe("5 files+15");
  });

  test.each([
    [6, "and 1 more"],
    [500, "and 495 more"],
  ])("%i files show the first five, then %p", async (files, more) => {
    const { screen } = mount({ files });

    await settle();

    expect(paths(screen)).toHaveLength(5);
    expect(screen.getByTestId("rail-more").textContent).toBe(more);
    expect(screen.getByTestId("output-rail-changes").textContent).toBe(
      `${files} files+${files * 3}`
    );
  });

  test("a session that changed nothing says so, with no counts", async () => {
    const { screen } = mount({ files: 0 });

    await settle();

    expect(screen.getByTestId("output-rail-changes").textContent).toBe("No changes yet");
    expect(paths(screen)).toEqual([]);
  });
});

describe("opening the panel from the rail", () => {
  const scrolled = useLayout();

  // The list that takes the scroll is lazy: loaded first, it is mounted as soon as Changes opens.
  beforeAll(async () => void (await import("../../diffs/workers.tsx")), 30_000);

  test("a file opens the whole session's Changes, scrolled to that file", async () => {
    const { screen } = mount({ files: 40 });

    await settle();
    scrolled.length = 0;
    const fifth = screen.getAllByTestId("rail-file")[4];

    if (fifth === undefined) throw new Error("the rail lists five files");
    fireEvent.click(fifth);
    await settle();

    expect(screen.queryByTestId("output-rail")).toBeNull();
    expect(screen.getByTestId("diff-turn").textContent).toBe("All turns");
    // Past the first four files' header and four lines each: the fifth file's header.
    expect(scrolled.at(-1)).toBeGreaterThan(4 * 5 * 28);
  });

  test("“and N more” opens Changes at the top", async () => {
    const { screen } = mount({ files: 40 });

    await settle();
    scrolled.length = 0;
    fireEvent.click(screen.getByTestId("rail-more"));
    await settle();

    expect(screen.getByTestId("diff")).not.toBeNull();
    expect(scrolled.filter((top) => top > 0)).toEqual([]);
  });
});

describe("Activity and Where", () => {
  test("a Reconnecting Host leads the rail and says when it was last seen", async () => {
    const now = Date.parse("2026-10-27T12:00:00.000Z");

    setSystemTime(now);
    const { screen } = mount({ status: { state: "reconnecting", since: now - 18_000 } });

    await settle();

    expect(screen.getByTestId("rail-activity").textContent).toBe("Reconnecting");
    expect(screen.getByText(/· seen 18s ago$/)).not.toBeNull();
  });

  test("the branch shows how far it is ahead, and a linked pull request its number", async () => {
    const pullRequest = new PullRequestRef({
      repo: new RepoRef({ host: "github.com", owner: "lux", name: "polaris" }),
      number: 212,
    });

    const { screen } = mount({ model: modelOf({ pullRequest }) });

    await settle();
    const where = screen.getByRole("group", { name: "Where" });

    expect(where.textContent).toContain("↑3");
    expect(where.textContent).toContain("#212");
  });

  test("no pull request leaves its row out", async () => {
    const { screen } = mount();

    await settle();

    expect(screen.getByRole("group", { name: "Where" }).textContent).not.toContain("#");
  });
});

const other = SessionId.make("s2");

/** The rail on `first`, in a store that holds both sessions; `show` moves it to another. */
const mountTwo = (
  models: Readonly<Record<string, SessionModel>>,
  first: SessionId,
  changed = 0
) => {
  hosts += 1;
  const hostKey = `rail-host-${hosts}`;
  const bridge = installFakeBridge();
  const bytes = new TextEncoder().encode(patchOf(2));

  bridge.answer("git.diff", () => ({ ok: true, value: { bytes, files: 0, fileIndex: [] } }));
  bridge.answerOk("git.status", {
    branch: "main",
    head: "abc",
    ahead: 0,
    behind: 0,
    entries: Array.from(
      { length: changed },
      (_, i) => new GitStatusEntry({ path: `w${i}.ts`, origPath: null, index: "M", worktree: " " })
    ),
  });
  bridge.answerOk(
    "session.turns",
    new TurnPage({ turns: [], sequence: Sequence.make(1), hasMore: false })
  );
  const view = hostView(hostKey);

  const store: StoreApi<AppState> = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, capabilities: ["git.diff-turns"] } }],
    hostModels: {
      [hostKey]: hostModel([
        {
          id: "w1",
          sessions: Object.keys(models).map((id) => ({ id, state: "idle" as const })),
        },
      ]),
    },
    sessions: Object.fromEntries(
      Object.entries(models).map(([id, model]) => [sessionKey(hostKey, SessionId.make(id)), model])
    ),
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const Rail = ({ id }: { readonly id: SessionId }) =>
    useOutputOpen(uiKey(hostKey, id)) ? (
      <span data-testid="output-open" />
    ) : (
      <OutputRail hostKey={hostKey} sessionId={id} />
    );

  const tree = (id: SessionId) => (
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <Rail id={id} />
      </TooltipProvider>
    </AppProvider>
  );

  const screen = render(tree(first));

  return {
    screen,
    store,
    hostKey,
    bridge,
    show: (id: SessionId) => screen.rerender(tree(id)),
  };
};

const working = (index: number): TurnView => ({
  ...turnOf(index),
  turn: turnWith({ id: TurnId.make(`t${index}`), index, status: "working" }),
});

describe("opening Output on the session's first edit", () => {
  test("another session whose last Turn is already over opens nothing when the rail moves to it", async () => {
    const { screen, show } = mountTwo(
      { s1: modelOf({}, [turnOf(0)]), s2: modelOf({}, [turnOf(5)]) },
      sessionId
    );

    await settle();
    show(other);
    await settle();

    expect(screen.queryByTestId("output-open")).toBeNull();
    expect(screen.getByTestId("output-rail")).not.toBeNull();
  });

  test("a Turn that edits while the rail shows opens Output", async () => {
    const { screen, store, hostKey } = mountTwo({ s1: modelOf({}, [turnOf(0)]) }, sessionId);
    const key = sessionKey(hostKey, sessionId);

    await settle();
    expect(screen.queryByTestId("output-open")).toBeNull();
    act(() =>
      store.setState((s) => ({
        sessions: { ...s.sessions, [key]: modelOf({}, [turnOf(0), turnOf(1)]) },
      }))
    );
    await settle();

    expect(screen.getByTestId("output-open")).not.toBeNull();
  });

  test("a Turn that started and ended before the feed caught up, while the rail showed, still opens Output", async () => {
    const unsynced = { ...modelOf({}, [turnOf(0), working(1)]), synchronized: false };
    const { screen, store, hostKey } = mountTwo({ s1: unsynced }, sessionId);
    const key = sessionKey(hostKey, sessionId);

    await settle();
    act(() =>
      store.setState((s) => ({
        sessions: { ...s.sessions, [key]: modelOf({}, [turnOf(0), turnOf(1)]) },
      }))
    );
    await settle();

    expect(screen.getByTestId("output-open")).not.toBeNull();
  });
  test("a second Turn that started and ended before the feed caught up, never seen working, still opens Output", async () => {
    const unsynced = { ...modelOf({}, [turnOf(0), working(1)]), synchronized: false };
    const { screen, store, hostKey } = mountTwo({ s1: unsynced }, sessionId);
    const key = sessionKey(hostKey, sessionId);

    await settle();
    act(() =>
      store.setState((s) => ({
        sessions: { ...s.sessions, [key]: modelOf({}, [turnOf(0), turnOf(1), turnOf(2)]) },
      }))
    );
    await settle();

    expect(screen.getByTestId("output-open")).not.toBeNull();
  });
});

describe("the Changes block when git.diff fails", () => {
  const failing = { code: "Unavailable", message: "The host stopped answering" };

  test("a refetch that fails keeps the files it listed", async () => {
    const twoTurns = modelOf({}, [turnOf(0)]);
    const { screen, store, hostKey, bridge } = mountTwo({ s1: twoTurns }, sessionId);
    const key = sessionKey(hostKey, sessionId);

    await settle();
    expect(paths(screen)).toHaveLength(2);
    const asked = bridge.sent("git.diff").length;

    bridge.refuse("git.diff", failing);
    act(() =>
      store.setState((s) => ({
        sessions: { ...s.sessions, [key]: { ...twoTurns, turns: [turnOf(0), turnOf(1)] } },
      }))
    );
    await settle();

    expect(bridge.sent("git.diff").length).toBeGreaterThan(asked);
    expect(paths(screen)).toHaveLength(2);
    expect(screen.getByTestId("output-rail-changes").textContent).toBe("2 files+6");
  });

  test("a diff that fails with nothing listed says so, not “No changes yet” or the working tree's count", async () => {
    // No Turn yet, so no diff is asked for until the refusal is in place.
    const { screen, bridge, store, hostKey } = mountTwo({ s1: modelOf({}, []) }, sessionId, 4);
    const key = sessionKey(hostKey, sessionId);

    await settle();
    expect(bridge.sent("git.diff")).toEqual([]);
    bridge.refuse("git.diff", failing);
    // The rail's first Turn: its first answer is the failure.
    act(() =>
      store.setState((s) => ({
        sessions: { ...s.sessions, [key]: modelOf({}, [turnOf(1)]) },
      }))
    );
    await settle();

    expect(screen.getByTestId("output-rail-changes").textContent).toBe("Changes unavailable");
  });

  test("a Daemon diffing one Turn at a time never lists the last Turn's files under the next one", async () => {
    const { screen, store, hostKey, bridge } = mount({ files: 2, status: { capabilities: [] } });
    const key = sessionKey(hostKey, sessionId);

    await settle();
    expect(paths(screen)).toHaveLength(2);
    bridge.refuse("git.diff", failing);
    act(() =>
      store.setState((s) => ({
        sessions: { ...s.sessions, [key]: modelOf({}, [turnOf(0), turnOf(1)]) },
      }))
    );
    await settle();

    expect(screen.getByTestId("output-rail-changes").textContent).toBe("Changes unavailable");
  });
});
