import "../../test/dom.testing.ts";
import { TerminalOutput } from "@polaris/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type {
  IpcError,
  PolarisApi,
  SubscriptionListener,
  TerminalItem,
} from "../../../shared/api.ts";
import { setClientPlatform } from "../../../shared/platform.ts";
import { standInBridge } from "../bridge.ts";
import {
  applyShellAcceptRequest,
  decodeShellAcceptRequest,
  SHELL_ACCEPT_INTRODUCER,
} from "@polaris/protocol";
import { completionOf, configureCompletion } from "./completion/index.ts";
import { loaded } from "./loaded.ts";
import {
  disposeTerminal,
  fitTerminal,
  linkHintOf,
  mountTerminal,
  reattachDropped,
} from "./runtime.ts";
import type { TabStatus } from "./model/tabs.ts";
import { onTerminalStatus } from "./store.ts";
import { stillWaiting } from "../../../../../../tooling/test/stillWaiting.ts";

/** One `terminal` feed the runtime opened through the bridge. */
interface Feed {
  readonly hostKey: string;
  readonly terminalId: string;
  readonly listener: SubscriptionListener<TerminalItem>;
  closed: boolean;
}

/** The fields of the requests the runtime sends: ids, sizes, an action, input bytes. */
type Field = string | number | Uint8Array;

interface Sent {
  readonly method: string;
  readonly input: Readonly<Record<string, Field>>;
}

const feeds: Array<Feed> = [];

const sent: Array<Sent> = [];

/** While set, requests wait on it: a request still in flight. */
let inFlight: Promise<void> | null = null;

const bytes = (text: string) => new TextEncoder().encode(text);

const typed = (terminalId?: string) =>
  sent.flatMap(({ method, input }) =>
    method === "terminal.input" && (terminalId === undefined || terminalId === input.terminalId)
      ? // SAFETY: the runtime sends `terminal.input` with its bytes in `data`.
        [new TextDecoder().decode(input.data as Uint8Array)]
      : []
  );

const sentOf = (method: string) => sent.flatMap((s) => (s.method === method ? [s.input] : []));

const feedsOf = (terminalId: string) => feeds.filter((f) => f.terminalId === terminalId);

const latestFeed = (terminalId: string) => {
  const feed = feedsOf(terminalId).at(-1);

  if (feed === undefined) throw new Error(`no feed for ${terminalId}`);

  return feed;
};

const until = async (done: () => boolean, label: string) => {
  const arrived = stillWaiting(() => label);

  while (!done()) await new Promise((resolve) => setTimeout(resolve, 5));

  arrived();
};

const screen = (terminalId: string) => window.__polarisTerminal?.text(terminalId) ?? null;

interface OutputInit {
  data: Uint8Array;
  shellIntegrationNonce?: string;
  replayBytes?: number;
}

const output = (
  feed: Feed,
  text: string,
  shellIntegrationNonce?: string,
  replayBytes: number | null = shellIntegrationNonce === undefined ? null : 0
) => {
  const item: OutputInit = { data: bytes(text) };

  if (shellIntegrationNonce !== undefined) item.shellIntegrationNonce = shellIntegrationNonce;

  if (replayBytes !== null) item.replayBytes = replayBytes;
  feed.listener.items([TerminalOutput.Output(item)]);
};

const nonce = "0123456789abcdef0123456789abcdef";

const commandStart = `\x1b]133;C;polaris-nonce=${nonce}\x07`;

/** A prompt reading `line`; an authenticated one also announces the shell's accept binding. */
const shellPrompt = (line: string, authenticated: boolean, announced = authenticated) => {
  const suffix = authenticated ? `;polaris-nonce=${nonce}` : "";
  const osc = (type: number, data: string) => `\x1b]${type};${data}${suffix}\x07`;
  const announcement = announced ? osc(6973, "accept;1") : "";

  return `${osc(7, "file:///fixture/subdir")}${announcement}${osc(133, "A")}$ ${osc(133, "B")}${line}`;
};

/**
 * After the user's own `keys`, the Desktop wrote only accept requests, and the shell holding
 * `shellLine` would drop each one (ADR 0144): no edit the Desktop worked out reaches the line.
 */
const expectNoEditOf = (bytes: string, keys: string, shellLine: string) => {
  expect(bytes.startsWith(keys)).toBe(true);

  const requests = bytes
    .slice(keys.length)
    .split(SHELL_ACCEPT_INTRODUCER)
    .slice(1)
    .map((body) => decodeShellAcceptRequest(SHELL_ACCEPT_INTRODUCER + body, nonce));

  expect(bytes.slice(keys.length)).toStartWith(SHELL_ACCEPT_INTRODUCER);
  expect(requests).not.toContain(null);

  for (const request of requests)
    expect(
      request && applyShellAcceptRequest(request, { before: shellLine, after: "" })
    ).toBeNull();
};

const mountCompletion = (id: string, canGenerate = true) => {
  configureCompletion("host", id, { canGenerate, openedIn: "/fixture" });
  const { container } = mount("host", id);

  return { container, feed: latestFeed(id) };
};

const dropped: IpcError = { code: "NotConnected", message: "The Host disconnected." };

const mounted: Array<{ hostKey: string; terminalId: string }> = [];

const mount = (hostKey: string, terminalId: string, hostName = () => "fixture.local") => {
  const container = document.createElement("div");

  document.body.append(container);
  mounted.push({ hostKey, terminalId });

  return { container, unmount: mountTerminal(container, hostKey, terminalId, hostName) };
};

const press = (container: HTMLElement, init: KeyboardEventInit, event = "keydown") => {
  const input = container.querySelector("textarea");

  if (input === null) throw new Error("the terminal has no input");
  input.dispatchEvent(new KeyboardEvent(event, { bubbles: true, cancelable: true, ...init }));
};

const type = (container: HTMLElement, text: string) => {
  for (const key of text) {
    press(container, { key, keyCode: key.toUpperCase().charCodeAt(0) });

    // xterm reads Space on keypress; happy-dom does not synthesize it from keydown.
    if (key === " ") press(container, { key, keyCode: 32, charCode: 32 }, "keypress");
  }
};

beforeEach(() => {
  feeds.length = 0;
  sent.length = 0;
  inFlight = null;
  standInBridge({
    // SAFETY: the fake answers every request the runtime sends with `null`, their output type.
    request: ((method: string, input: Readonly<Record<string, Field>>) => {
      sent.push({ method, input });

      return (inFlight ?? Promise.resolve()).then(() => ({ ok: true, value: null }));
    }) as PolarisApi["request"],
    // SAFETY: the runtime opens only `terminal` feeds, whose items are TerminalItems.
    subscribe: ((
      _kind: "terminal",
      input: { hostKey: string; terminalId: string },
      listener: SubscriptionListener<TerminalItem>
    ) => {
      const feed: Feed = { ...input, listener, closed: false };

      feeds.push(feed);

      return () => {
        feed.closed = true;
      };
    }) as PolarisApi["subscribe"],
    onAppEvent: () => () => undefined,
  });
});

afterEach(() => {
  for (const { hostKey, terminalId } of mounted.splice(0)) disposeTerminal(hostKey, terminalId);
  document.body.replaceChildren();
  standInBridge(null);
  setClientPlatform(null);
});

describe("attaching", () => {
  test("a mounted terminal shows its feed's output and reports the shell's exit", async () => {
    const exits: Array<TabStatus> = [];
    const off = onTerminalStatus("t-out", (status) => exits.push(status));

    mount("host", "t-out");
    const feed = latestFeed("t-out");

    expect(feed.hostKey).toBe("host");
    output(feed, "hello from the shell\r\n");
    await until(() => screen("t-out")?.includes("hello from the shell") === true, "output");

    feed.listener.items([TerminalOutput.Exit({ code: 3 })]);
    off();

    expect(exits).toEqual([{ kind: "exited", code: 3 }]);
  });

  test("unmounting keeps the terminal and its scrollback; mounting again doesn't reattach", async () => {
    const first = mount("host", "t-keep");

    output(latestFeed("t-keep"), "still here\r\n");
    await until(() => screen("t-keep")?.includes("still here") === true, "output");
    first.unmount();
    mount("host", "t-keep");

    expect(feedsOf("t-keep")).toHaveLength(1);
    expect(latestFeed("t-keep").closed).toBe(false);
    expect(screen("t-keep")).toContain("still here");
  });

  test("beyond four hidden terminals the least recently shown is dropped, closing its feed", () => {
    const ids = ["t-h1", "t-h2", "t-h3", "t-h4", "t-h5"];

    for (const id of ids) mount("host", id).unmount();

    expect(ids.map((id) => latestFeed(id).closed)).toEqual([true, false, false, false, false]);
    expect(screen("t-h1")).toBeNull();

    mount("host", "t-h1");

    expect(feedsOf("t-h1")).toHaveLength(2);
  });

  test("disposing a closed terminal closes its feed and forgets it", () => {
    mount("host", "t-gone");
    disposeTerminal("host", "t-gone");

    expect(latestFeed("t-gone").closed).toBe(true);
    expect(screen("t-gone")).toBeNull();
  });
});

describe("Shell Integration", () => {
  test("attach metadata enables Host generators; older Daemons can drive static suggestions only", async () => {
    const { container: legacyContainer, feed: legacy } = mountCompletion("t-legacy");
    output(legacy, shellPrompt("git che", false));
    await until(
      () =>
        completionOf("host", "t-legacy")
          ?.view()
          .items.some((item) => item.name === "checkout") === true,
      "static checkout suggestion"
    );
    type(legacyContainer, "ckout feat");
    output(legacy, "ckout feat");
    await until(
      () => screen("t-legacy")?.includes("git checkout feat") === true,
      "legacy input echo"
    );

    // The legacy line is parsed and queued for completion before this positive control.
    const { container } = mount("host", "t-nonce");
    const authenticated = latestFeed("t-nonce");
    output(
      authenticated,
      shellPrompt("", true).replace("file:///fixture", "file://fixture.local/fixture"),
      nonce
    );
    await until(() => screen("t-nonce")?.includes("$") === true, "prompt before popup placement");
    configureCompletion("host", "t-nonce", { canGenerate: true, openedIn: "/fixture" });
    type(container, "git checkout feat");
    await until(
      () => typed("t-nonce").join("") === "git checkout feat",
      "typed command at the PTY"
    );
    output(authenticated, "git checkout feat");
    await until(
      () =>
        sentOf("terminal.completionGenerate").some((request) => request.terminalId === "t-nonce"),
      "authenticated Host generator"
    );
    const generators = sentOf("terminal.completionGenerate");
    expect(generators[0]).toMatchObject({
      hostKey: "host",
      terminalId: "t-nonce",
      cwd: "/fixture/subdir",
    });
    expect(generators.every((request) => request.terminalId === "t-nonce")).toBe(true);
  });

  test("a Host without the completion capability is never asked to run a generator", async () => {
    // The capable Terminal types last, so its request comes after any the other could send.
    for (const [id, canGenerate] of [
      ["t-incapable", false],
      ["t-capable", true],
    ] as const) {
      const { container, feed } = mountCompletion(id, canGenerate);

      output(feed, shellPrompt("", true), nonce);
      await until(() => screen(id)?.includes("$") === true, "prompt");
      type(container, "git checkout feat");
      await until(() => typed(id).join("") === "git checkout feat", "typed command");
      output(feed, "git checkout feat");
      await until(() => screen(id)?.includes("git checkout feat") === true, "echo");
      await new Promise(requestAnimationFrame);
    }

    await until(() => sentOf("terminal.completionGenerate").length > 0, "a Host generator");
    expect(new Set(sentOf("terminal.completionGenerate").map((r) => r.terminalId))).toEqual(
      new Set(["t-capable"])
    );
  });
});

describe("accept requests", () => {
  const open = (id: string) => completionOf("host", id)?.view().open === true;

  const ready = async (id: string) => {
    const { container } = mount("host", id);
    output(latestFeed(id), shellPrompt("git che", true), nonce);
    await until(() => open(id) && completionOf("host", id)?.view().keys === "tabOrEnter", "ready");

    return container;
  };

  test("Tab at an announced prompt writes one accept request to the PTY and nothing else", async () => {
    const container = await ready("t-accept-tab");

    press(container, { key: "Tab", keyCode: 9 });
    expect(typed("t-accept-tab").map((bytes) => decodeShellAcceptRequest(bytes, nonce))).toEqual([
      { expected: "git che", replacement: "git checkout", separator: true },
    ]);
  });

  test("a 133;C printed without the nonce closes the popup, and Tab then goes to the shell", async () => {
    const id = "t-accept-forged-c";
    const container = await ready(id);

    output(latestFeed(id), "\x1b]133;C\x07");
    await until(() => !open(id), "the popup closed");
    // The next prompt doesn't announce the binding, so only the forged C ended the window.
    output(latestFeed(id), `\r\n${shellPrompt("git che", true, false)}`);
    await until(() => open(id), "the popup again");
    press(container, { key: "Tab", keyCode: 9 });
    expect(typed(id)).toEqual(["\t"]);
  });

  test("an Enter that goes to the shell closes the popup", async () => {
    const id = "t-accept-enter";
    const container = await ready(id);

    press(container, { key: "Escape", keyCode: 27 });
    output(latestFeed(id), "c");
    await until(() => open(id), "the popup on git chec");
    press(container, { key: "Enter", keyCode: 13, ctrlKey: true });
    await until(() => typed(id).includes("\r"), "Enter reaches the shell");
    expect(open(id)).toBe(false);
  });

  test("Enter never leaks a raw carriage return while requestAnimationFrame is held", async () => {
    const id = "t-accept-enter-raf";
    const container = await ready(id);
    const feed = latestFeed(id);
    const queued: Array<FrameRequestCallback> = [];
    const originalRaf = globalThis.requestAnimationFrame;

    globalThis.requestAnimationFrame = (cb) => {
      queued.push(cb);

      return queued.length;
    };

    try {
      // Deliver an echo while rAF is held so framePending is true when Enter arrives.
      output(feed, "c");
      await until(() => screen(id)?.includes("git chec") === true, "echo parsed");
      expect(queued.length).toBeGreaterThan(0);

      press(container, { key: "Enter", keyCode: 13 });
      expect(typed(id).join("")).not.toContain("\r");

      // A harmless scroll/write while rAF is held accepts instead of leaking \r.
      output(feed, "\x1b[0m");
      // xterm parses on a timer each write sets, so once a later terminal's is parsed, this one's is.
      mount("host", `${id}-later`);
      output(latestFeed(`${id}-later`), "later");
      await until(() => screen(`${id}-later`)?.includes("later") === true, "a later write parsed");
      press(container, { key: "Enter", keyCode: 13 });
      expect(typed(id).join("")).not.toContain("\r");
      expect(typed(id).map((b) => decodeShellAcceptRequest(b, nonce))).toEqual([
        { expected: "git chec", replacement: "git checkout", separator: true },
      ]);
    } finally {
      globalThis.requestAnimationFrame = originalRaf;
    }
  });

  test.each([
    [
      "bash 5.3",
      `\x1b]7;file://fixture.local/fixture/subdir;polaris-nonce=${nonce}\x07\x1b]6973;accept;1;polaris-nonce=${nonce}\x07\x1b[?2004h\x1b]133;A;polaris-nonce=${nonce}\x07$ \x1b]133;B;polaris-nonce=${nonce}\x07`,
      `\r\x1b[K\r\x1b]133;A;polaris-nonce=${nonce}\x07$ \x1b]133;B;polaris-nonce=${nonce}\x07git checkout `,
    ],
    [
      "fish 3.7.1",
      `\x1b]7;file://fixture.local/fixture/subdir;polaris-nonce=${nonce}\x07\x1b]6973;accept;1;polaris-nonce=${nonce}\x07\x1b]133;A;polaris-nonce=${nonce}\x07fish-fixture> \x1b]133;B;polaris-nonce=${nonce}\x07`,
      `\r\x1b[K\x1b]7;file://fixture.local/fixture/subdir;polaris-nonce=${nonce}\x07\x1b]6973;accept;1;polaris-nonce=${nonce}\x07\x1b]133;A;polaris-nonce=${nonce}\x07fish-fixture> \x1b]133;B;polaris-nonce=${nonce}\x07\x1b[32mgit\x1b[39m checkout `,
    ],
  ] as const)(
    "%s redraw after accept keeps Host generators available for subsequent typing",
    async (shellName, initialPrompt, redrawBytes) => {
      const id = `t-redraw-${shellName.replaceAll(/[^a-z0-9]/g, "-")}`;
      const { container, feed } = mountCompletion(id);

      output(feed, initialPrompt, nonce);
      await until(
        () => screen(id)?.includes("$") === true || screen(id)?.includes("fish-fixture>") === true,
        "prompt"
      );
      await new Promise(requestAnimationFrame);

      type(container, "git che");
      await until(() => typed(id).join("") === "git che", "typed git che");
      output(feed, "git che");
      await until(
        () => open(id) && completionOf("host", id)?.view().keys === "tabOrEnter",
        "popup open"
      );

      press(container, { key: "Tab", keyCode: 9 });
      await until(
        () => typed(id).some((chunk) => chunk.startsWith(SHELL_ACCEPT_INTRODUCER)),
        "accept sent"
      );

      output(feed, redrawBytes);
      await until(() => screen(id)?.includes("git checkout ") === true, "redrawn line");
      await new Promise(requestAnimationFrame);

      type(container, "ma");
      output(feed, "ma");
      await until(
        () => sentOf("terminal.completionGenerate").some((request) => request.terminalId === id),
        `${shellName} Host generator after redraw`
      );
      expect(sentOf("terminal.completionGenerate").find((r) => r.terminalId === id)).toMatchObject({
        hostKey: "host",
        terminalId: id,
        cwd: "/fixture/subdir",
      });
    }
  );
});

describe("input", () => {
  test("typeahead after Ctrl+C is not lost when the first redraw shows only a prefix", async () => {
    const id = "t-review-interrupt-typeahead";
    const { container } = mount("host", id);
    const feed = latestFeed(id);
    output(feed, shellPrompt("git status", true), nonce);
    await until(() => screen(id)?.includes("git status") === true, "old editable prompt");
    press(container, { key: "c", keyCode: 67, ctrlKey: true });
    type(container, "git chek");
    await until(() => typed(id).join("") === "\x03git chek", "typeahead reaches Host");
    output(feed, `^C\r\n${shellPrompt("git che", true)}`);
    await until(() => screen(id)?.includes("git che") === true, "partial live echo");
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    press(container, { key: "Tab", keyCode: 9 });
    expectNoEditOf(typed(id).join(""), "\x03git chek", "git chek");
  });

  test("keystrokes reach the PTY in order, batched behind the request in flight", async () => {
    let finish = () => {};

    inFlight = new Promise((resolve) => {
      finish = resolve;
    });
    const { container } = mount("host", "t-in");

    type(container, "l");
    type(container, "s");
    press(container, { key: "Enter", keyCode: 13 });

    expect(typed()).toEqual(["l"]);
    expect(sentOf("terminal.input")[0]).toMatchObject({ hostKey: "host", terminalId: "t-in" });

    inFlight = null;
    finish();
    await until(() => typed().length === 2, "the batched input");

    expect(typed()).toEqual(["l", "s\r"]);
  });

  test("the Windows paste key asks main to paste instead of typing into the shell", () => {
    setClientPlatform("win32");
    const { container } = mount("host", "t-paste");

    press(container, { key: "V", keyCode: 86, ctrlKey: true, shiftKey: true });

    expect(sentOf("edit.run")).toEqual([{ action: "paste" }]);
    expect(typed()).toEqual([]);
  });

  test("the Windows copy key copies the terminal's selection", async () => {
    setClientPlatform("win32");
    const { container } = mount("host", "t-copy");

    output(latestFeed("t-copy"), "copy me");
    await until(() => screen("t-copy")?.includes("copy me") === true, "output");
    loaded.runtime?.selectAll("host", "t-copy");
    press(container, { key: "C", keyCode: 67, ctrlKey: true, shiftKey: true });

    expect(sentOf("clipboard.write")).toHaveLength(1);
    expect(String(sentOf("clipboard.write")[0]?.text).trim()).toBe("copy me");
    expect(typed()).toEqual([]);
  });
});

describe("reattaching", () => {
  test("a feed dropped with the connection reattaches with its Host, onto a cleared screen", async () => {
    mount("host", "t-drop");
    const first = latestFeed("t-drop");

    output(first, "before the drop\r\n");
    await until(() => screen("t-drop")?.includes("before the drop") === true, "output");
    first.listener.end?.(dropped);

    reattachDropped("another-host");
    expect(feedsOf("t-drop")).toHaveLength(1);

    reattachDropped("host");
    expect(feedsOf("t-drop")).toHaveLength(2);
    expect(screen("t-drop")).not.toContain("before the drop");

    output(latestFeed("t-drop"), "replayed\r\n");
    await until(() => screen("t-drop")?.includes("replayed") === true, "the replay");
    reattachDropped("host");

    expect(feedsOf("t-drop")).toHaveLength(2);
  });

  const nextFrame = () => new Promise(requestAnimationFrame);

  async function parsedOutput(id: string, text: string) {
    await until(() => screen(id)?.includes(text) === true, text);
    await nextFrame();
  }

  const evictHidden = (id: string) => {
    for (let i = 0; i < 4; i++) mount("host", `evict-fill-${i}`).unmount();
    expect(screen(id)).toBeNull();
  };

  test("the input FIFO survives eviction while a request is in flight", async () => {
    const id = "t-evicted-input";
    let finish = () => {};

    inFlight = new Promise((resolve) => {
      finish = resolve;
    });
    const original = mount("host", id);
    type(original.container, "ab");
    original.unmount();
    evictHidden(id);
    const replacement = mount("host", id);
    type(replacement.container, "c");
    expect(typed(id)).toEqual(["a"]);
    inFlight = null;
    finish();
    await until(() => typed(id).join("") === "abc", "the ordered input after eviction");
  });

  test("eviction keeps held keys; closing the evicted terminal forgets them", async () => {
    const id = "t-evicted-key";
    const open = () => completionOf("host", id)?.view().open === true;
    const original = mount("host", id);
    output(latestFeed(id), shellPrompt("git che", true), nonce);
    await until(open, "initial completion");
    const escape = { key: "Escape", keyCode: 27 };
    press(original.container, escape);
    original.unmount();
    evictHidden(id);

    const replacement = mount("host", id);
    output(latestFeed(id), shellPrompt("git che", true), nonce);
    await parsedOutput(id, "git che");
    press(replacement.container, { ...escape, repeat: true });
    expect(typed(id)).toEqual([]);
    replacement.unmount();
    evictHidden(id);
    disposeTerminal("host", id);

    const fresh = mount("host", id);
    output(latestFeed(id), shellPrompt("git che", true), nonce);
    await until(open, "completion after explicit close");
    output(latestFeed(id), `\r\n${commandStart}running`);
    await parsedOutput(id, "running");
    press(fresh.container, { ...escape, repeat: true });
    expect(typed(id)).toEqual(["\x1b"]);
  });

  test("remounting after eviction ignores replayed accept;1 until a live prompt arrives", async () => {
    const id = "t-evicted-replay-accept";
    const original = mount("host", id);
    output(latestFeed(id), shellPrompt("git che", true), nonce);
    await until(
      () =>
        completionOf("host", id)?.view().open === true &&
        completionOf("host", id)?.view().keys === "tabOrEnter",
      "initial ready prompt"
    );

    original.unmount();
    evictHidden(id);

    const replacement = mount("host", id);
    const reattached = latestFeed(id);
    const replay = shellPrompt("git che", true);
    output(reattached, replay, nonce, bytes(replay).byteLength);
    await parsedOutput(id, "git che");
    expect(completionOf("host", id)?.view().open).toBe(true);

    press(replacement.container, { key: "Tab", keyCode: 9 });
    expect(typed(id)).toEqual(["\t"]);

    output(reattached, `\r\n${shellPrompt("git che", true)}`);
    await until(
      () =>
        completionOf("host", id)?.view().open === true &&
        completionOf("host", id)?.view().keys === "tabOrEnter",
      "live prompt re-enables accept"
    );
    press(replacement.container, { key: "Tab", keyCode: 9 });
    expect(
      typed(id)
        .slice(1)
        .map((b) => decodeShellAcceptRequest(b, nonce))
    ).toEqual([{ expected: "git che", replacement: "git checkout", separator: true }]);
  });

  test.each([false, true])(
    "drop and reattach cannot edit partial pre-drop typeahead (evicted: %s)",
    async (evict) => {
      const id = "t-evicted-recovery";
      const original = mount("host", id);
      const first = latestFeed(id);
      output(first, shellPrompt("git che", true), nonce);
      await until(() => completionOf("host", id)?.view().open === true, "initial completion");
      output(first, `\r\n${commandStart}running`);
      await parsedOutput(id, "running");
      type(original.container, "git chek");
      await until(() => typed(id).join("") === "git chek", "typeahead reaches Host");
      await nextFrame();
      first.listener.end?.(dropped);
      let replacement = original;

      if (evict) {
        original.unmount();

        evictHidden(id);
        replacement = mount("host", id);
      } else {
        reattachDropped("host");
      }

      const next = latestFeed(id);
      expect(feedsOf(id)).toHaveLength(2);
      const replay = "replayed running command\r\n";
      output(next, replay, nonce, bytes(replay).byteLength);
      await parsedOutput(id, "replayed running command");
      output(next, shellPrompt("git che", true));
      await parsedOutput(id, "git che");
      press(replacement.container, { key: "Tab", keyCode: 9 });
      expectNoEditOf(typed(id).join(""), "git chek", "git chek");
    }
  );

  test.each([
    ["Enter", 13, "\r"],
    ["Tab", 9, "\t"],
    ["Escape", 27, "\x1b"],
  ] as const)("a held %s cannot reach the PTY across reattach", async (key, keyCode, data) => {
    const id = `t-held-${key}`;
    const { container } = mount("host", id);
    const feed = latestFeed(id);
    output(feed, shellPrompt("git che", true), nonce);
    await until(() => completionOf("host", id)?.view().open === true, "the completion popup");
    press(container, { key, keyCode });
    const before = typed();
    expect(before.map((bytes) => decodeShellAcceptRequest(bytes, nonce))).toEqual(
      key === "Escape"
        ? []
        : [{ expected: "git che", replacement: "git checkout", separator: true }]
    );

    feed.listener.end?.(dropped);
    reattachDropped("host");
    press(container, { key, keyCode, repeat: true });
    type(container, "x");
    await until(() => typed().join("").endsWith("x"), "input after reattach");
    expect(typed().join("")).toBe(`${before.join("")}x`);

    container
      .querySelector("textarea")
      ?.dispatchEvent(new KeyboardEvent("keyup", { key, keyCode, bubbles: true }));
    press(container, { key, keyCode });
    await until(() => typed().join("").endsWith(data), "the fresh key press");
    expect(typed().join("")).toBe(`${before.join("")}x${data}`);
  });

  test.each([
    ["ended cleanly", null],
    ["lost its terminal", { code: "NotFound", message: "No such terminal." }],
  ] as const)("a feed that %s isn't reattached", (_, error) => {
    mount("host", "t-ended");
    latestFeed("t-ended").listener.end?.(error);
    reattachDropped("host");

    expect(feedsOf("t-ended")).toHaveLength(1);
  });

  test("a feed whose terminal is gone marks it exited and lost, without a code", () => {
    const exits: Array<TabStatus> = [];
    const off = onTerminalStatus("t-missing", (status) => exits.push(status));

    mount("host", "t-missing");
    latestFeed("t-missing").listener.end?.({ code: "NotFound", message: "No such terminal." });
    off();

    expect(exits).toEqual([{ kind: "exited", code: null, lost: true }]);
  });
});

describe("resizing", () => {
  const proto = HTMLElement.prototype;

  const descriptors = ["offsetWidth", "offsetHeight"].map(
    (name) => [name, Object.getOwnPropertyDescriptor(proto, name)] as const
  );

  const layout = document.createElement("style");

  /** happy-dom has no layout: xterm measures a 7×21 px cell, its container is `width`×`height`. */
  const size = (width: number, height: number) => {
    layout.textContent = `.w-full { width: ${width}px; } .h-full { height: ${height}px; } .xterm { padding: 0px; }`;
  };

  beforeAll(() => {
    for (const [name, cell] of [
      ["offsetWidth", 7 * 32],
      ["offsetHeight", 16],
    ] as const) {
      Object.defineProperty(proto, name, {
        configurable: true,
        get(this: HTMLElement) {
          return this.classList.contains("xterm-char-measure-element") ? cell : 0;
        },
      });
    }

    document.head.append(layout);
  });

  afterAll(() => {
    for (const [name, descriptor] of descriptors)
      if (descriptor !== undefined) Object.defineProperty(proto, name, descriptor);

    layout.remove();
  });

  test("the Daemon hears the size once it settles, not every step of a drag", async () => {
    size(800, 400);
    mount("host", "t-size");
    await until(() => sentOf("terminal.resize").length === 1, "the first fit");

    expect(sentOf("terminal.resize")).toEqual([
      { hostKey: "host", terminalId: "t-size", cols: 112, rows: 19 },
    ]);

    size(600, 300);
    fitTerminal("host", "t-size");
    size(500, 200);
    fitTerminal("host", "t-size");
    // Timers fire in order, so a size sent for an earlier step is already here with the last one.
    await until(() => sentOf("terminal.resize").some((r) => r.cols === 69), "the settled size");

    expect(sentOf("terminal.resize").slice(1)).toEqual([
      { hostKey: "host", terminalId: "t-size", cols: 69, rows: 9 },
    ]);
  });
});

describe("the link hint (ENG-1159)", () => {
  const hint = () => document.querySelector('[data-testid="terminal-link-hint"]');
  const at = new MouseEvent("mousemove", { clientX: 40, clientY: 60 });
  const url = "https://github.com/polaris/pull/12";

  test("unmounting the terminal under the pointer takes its hint away, another's unmount doesn't", () => {
    const { unmount } = mount("local", "t-hint");
    const other = mount("local", "t-other");

    linkHintOf("local", "t-hint")?.hover(at, url);
    other.unmount();
    expect(hint()).not.toBeNull();
    unmount();
    expect(hint()).toBeNull();
  });

  test("closing the terminal under the pointer takes its hint away", () => {
    mount("local", "t-closed");
    linkHintOf("local", "t-closed")?.hover(at, url);
    expect(hint()).not.toBeNull();
    disposeTerminal("local", "t-closed");
    expect(hint()).toBeNull();
  });
});
