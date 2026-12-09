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
  const deadline = Date.now() + 2000;

  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

const screen = (terminalId: string) => window.__polarisTerminal?.text(terminalId) ?? null;

const output = (feed: Feed, text: string, shellIntegrationNonce?: string) => {
  const data = bytes(text);
  feed.listener.items([
    TerminalOutput.Output(
      shellIntegrationNonce === undefined ? { data } : { data, shellIntegrationNonce }
    ),
  ]);
};

const nonce = "0123456789abcdef0123456789abcdef";

const commandStart = `\x1b]133;C;polaris-nonce=${nonce}\x07`;

const shellPrompt = (line: string, authenticated: boolean) => {
  const suffix = authenticated ? `;polaris-nonce=${nonce}` : "";
  const osc = (type: number, data: string) => `\x1b]${type};${data}${suffix}\x07`;

  return `${osc(7, "file:///fixture/subdir")}${osc(133, "A")}$ ${osc(133, "B")}${line}`;
};

const mountCompletion = (id: string) => {
  configureCompletion("host", id, { canGenerate: true, openedIn: "/fixture" });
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
    expect(typed(id).join("")).toBe("\x03git chek\t");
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

  const cycle = (label: string) => `\r\n${commandStart}${label}\r\n${shellPrompt("", true)}`;

  for (const delivery of ["drained live", "replay only", "live before reply"] as const) {
    test(`fresh submitted commands recover after ${delivery}`, async () => {
      const id = "t-proof-" + delivery;
      const { container } = mount("host", id);
      const first = latestFeed(id);
      output(first, shellPrompt("git che", true), nonce);
      await until(() => completionOf("host", id)?.view().open === true, "initial completion");

      const submit = async (text: string) => {
        const before = typed(id).join("");
        type(container, text);
        press(container, { key: "Enter", keyCode: 13 });
        await until(() => typed(id).join("") === before + text + "\r", text + " delivered to Host");
      };

      if (delivery === "replay only") await submit("a");
      first.listener.end?.(dropped);
      reattachDropped("host");
      const next = latestFeed(id);
      output(
        next,
        "old scrollback" + (delivery === "replay only" ? cycle("first done") : "\r\n"),
        nonce
      );
      await parsedOutput(id, "old scrollback");

      if (delivery === "live before reply") {
        type(container, "a");
        await until(() => typed(id).join("") === "a", "command reaches Host");
        await nextFrame();
        let finish = () => {};

        inFlight = new Promise<void>((resolve) => {
          finish = resolve;
        });
        press(container, { key: "Enter", keyCode: 13 });
        expect(typed(id).join("")).toBe("a\r");
        output(next, cycle("first done"));
        await parsedOutput(id, "first done");
        inFlight = null;
        finish();
        await nextFrame();
      } else if (delivery === "drained live") {
        await submit("a");
        await nextFrame();
        output(next, cycle("first done"));
        await parsedOutput(id, "first done");
      }

      for (const text of ["b", "c", "d"]) {
        await submit(text);
        await nextFrame();
        output(next, cycle(text + " done"));
        await parsedOutput(id, text + " done");
      }

      const before = typed(id).join("");
      type(container, "git che");
      await until(
        () => typed(id).join("") === before + "git che",
        "fresh typing delivered to Host"
      );
      output(next, "git che");
      await parsedOutput(id, "git che");
      const taken = completionOf("host", id)?.accept(0);
      expect({ accepted: taken, bytes: typed(id).join("").slice(before.length) }).toEqual({
        accepted: true,
        bytes: "git che\x7f\x7f\x7fcheckout ",
      });
    });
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

  test.each(["end", "exit"])(
    "a late %s from the evicted feed cannot forget the replacement's recovery",
    async (event) => {
      const id = "t-stale-feed";
      const original = mount("host", id);
      const stale = latestFeed(id);
      original.unmount();
      evictHidden(id);
      const replacement = mount("host", id);

      if (event === "end") stale.listener.end?.(null);
      else stale.listener.items([TerminalOutput.Exit({ code: 0 })]);
      replacement.unmount();
      evictHidden(id);
      mount("host", id);
      output(latestFeed(id), shellPrompt("git che", true), nonce);
      await parsedOutput(id, "git che");
      expect(completionOf("host", id)?.view().open).toBe(false);
    }
  );

  test("eviction keeps held keys and suspends completion; closing the evicted terminal forgets both", async () => {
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
    expect(open()).toBe(false);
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
      output(next, "replayed running command\r\n", nonce);
      await parsedOutput(id, "replayed running command");
      output(next, shellPrompt("git che", true));
      await parsedOutput(id, "git che");
      press(replacement.container, { key: "Tab", keyCode: 9 });
      expect(typed(id).join("")).toBe("git chek\t");
    }
  );

  test("replayed prompts and live prompts before input drains cannot reenable completion", async () => {
    const id = "t-replay-barrier";
    const { container } = mount("host", id);
    const open = () => completionOf("host", id)?.view().open === true;
    const first = latestFeed(id);
    output(first, shellPrompt("git che", true), nonce);
    await until(open, "initial completion");
    type(container, "c");
    first.listener.end?.(dropped);
    expect(open()).toBe(false);
    reattachDropped("host");
    const feed = latestFeed(id);

    const parsed = async (text: string) => {
      await until(() => screen(id)?.includes(text) === true, text);
      await new Promise(requestAnimationFrame);
    };

    output(feed, shellPrompt("git che", true), nonce);
    await parsed("git che");
    expect(open()).toBe(false);

    let finish = () => {};

    inFlight = new Promise((resolve) => {
      finish = resolve;
    });
    type(container, "x");
    output(feed, `\r\n${shellPrompt("git check", true)}`);
    await parsed("git check");
    expect(open()).toBe(false);
    inFlight = null;
    finish();
    output(feed, "o");
    await parsed("git checko");
    expect(open()).toBe(false);
    output(feed, `\r\n${shellPrompt("git checkou", false)}`);
    await parsed("git checkou");
    expect(open()).toBe(false);
    output(feed, `\r\n$ \x1b]133;B;polaris-nonce=${nonce}\x07git ch`);
    await parsed("$ git ch\n");
    expect(open()).toBe(false);

    press(container, { key: "Enter", keyCode: 13 });
    await new Promise(requestAnimationFrame);
    output(feed, `\r\n${commandStart}running next command`);
    await parsed("running next command");
    type(container, "git che");
    await until(() => typed(id).join("") === "cx\rgit che", "post-command-start typeahead");
    output(feed, `\r\n${shellPrompt("git ch", true)}`);
    await parsed("running next command\n$ git ch\n");
    expect(completionOf("host", id)?.accept(0)).toBe(false);
    output(feed, "e");
    await parsed("running next command\n$ git che\n");
    expect(open()).toBe(false);

    press(container, { key: "Enter", keyCode: 13 });
    await new Promise(requestAnimationFrame);
    output(feed, `\r\n${commandStart}typeahead submitted\r\n${shellPrompt("", true)}`);
    await parsed("typeahead submitted\n$");
    type(container, "git che");
    output(feed, "git che");
    await until(
      () => open() && completionOf("host", id)?.view().keys === "tabOrEnter",
      "fresh prompt after typeahead submission"
    );
    press(container, { key: "Tab", keyCode: 9 });
    expect(typed(id).join("")).toBe("cx\rgit che\rgit che\x7f\x7f\x7fcheckout ");
  });

  test.each([
    ["Enter", 13, "\r"],
    ["Tab", 9, "\t"],
    ["Escape", 27, "\x1b"],
  ] as const)("a held %s cannot reach the PTY across reattach", async (key, keyCode, data) => {
    const id = `t-held-${key}`;
    const { container } = mount("host", id);
    const feed = latestFeed(id);
    output(feed, shellPrompt("git che", false));
    await until(() => completionOf("host", id)?.view().open === true, "the completion popup");
    press(container, { key, keyCode });
    const before = typed();
    expect(before).toEqual(key === "Escape" ? [] : ["\x7f\x7f\x7fcheckout "]);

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
    await until(() => sentOf("terminal.resize").length === 2, "the settled size");
    await new Promise((resolve) => setTimeout(resolve, 120));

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
