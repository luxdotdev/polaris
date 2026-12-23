import "../../test/dom.testing.ts";
import { TerminalOutput } from "@polaris/client";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { decodeShellAcceptRequest } from "@polaris/protocol";
import type { PolarisApi, SubscriptionListener, TerminalItem } from "../../../shared/api.ts";
import { standInBridge } from "../bridge.ts";
import { completionOf } from "./completion/index.ts";
import { disposeTerminal, mountTerminal } from "./runtime.ts";
import { stillWaiting } from "../../../../../../tooling/test/stillWaiting.ts";

interface Feed {
  readonly hostKey: string;
  readonly terminalId: string;
  readonly listener: SubscriptionListener<TerminalItem>;
}

type Field = string | number | Uint8Array;

interface Sent {
  readonly method: string;
  readonly input: Readonly<Record<string, Field>>;
}

const feeds: Array<Feed> = [];

const sent: Array<Sent> = [];

const mounted: Array<{ hostKey: string; terminalId: string }> = [];

const nonce = "0123456789abcdef0123456789abcdef";

const commandStart = `\x1b]133;C;polaris-nonce=${nonce}\x07`;

const bytes = (text: string) => new TextEncoder().encode(text);

const screen = (terminalId: string) => window.__polarisTerminal?.text(terminalId) ?? null;

const latestFeed = (terminalId: string) => {
  const feed = feeds.filter((f) => f.terminalId === terminalId).at(-1);

  if (feed === undefined) throw new Error(`no feed for ${terminalId}`);

  return feed;
};

const typed = (terminalId: string) =>
  sent.flatMap(({ method, input }) =>
    method === "terminal.input" && terminalId === input.terminalId
      ? // SAFETY: the runtime sends `terminal.input` with its bytes in `data`.
        [new TextDecoder().decode(input.data as Uint8Array)]
      : []
  );

const until = async (done: () => boolean, label: string) => {
  const arrived = stillWaiting(() => label);

  while (!done()) await new Promise((resolve) => setTimeout(resolve, 5));

  arrived();
};

const parsedOutput = async (id: string, text: string) => {
  await until(() => screen(id)?.includes(text) === true, text);
  await new Promise(requestAnimationFrame);
};

const shellPrompt = (line: string, authenticated: boolean, announced = authenticated) => {
  const suffix = authenticated ? `;polaris-nonce=${nonce}` : "";
  const osc = (type: number, data: string) => `\x1b]${type};${data}${suffix}\x07`;
  const announcement = announced ? osc(6973, "accept;1") : "";

  return `${osc(7, "file:///fixture/subdir")}${announcement}${osc(133, "A")}$ ${osc(133, "B")}${line}`;
};

interface OutputInit {
  data: Uint8Array;
  shellIntegrationNonce?: string;
  replayBytes?: number;
}

const outputBytes = (
  feed: Feed,
  data: Uint8Array,
  shellIntegrationNonce?: string,
  replayBytes?: number
) => {
  const item: OutputInit = { data };

  if (shellIntegrationNonce !== undefined) item.shellIntegrationNonce = shellIntegrationNonce;

  if (replayBytes !== undefined) item.replayBytes = replayBytes;
  feed.listener.items([TerminalOutput.Output(item)]);
};

const output = (
  feed: Feed,
  text: string,
  shellIntegrationNonce?: string,
  replayBytes: number | null = shellIntegrationNonce === undefined ? null : 0
) => {
  outputBytes(feed, bytes(text), shellIntegrationNonce, replayBytes ?? undefined);
};

const mount = (hostKey: string, terminalId: string) => {
  const container = document.createElement("div");

  document.body.append(container);
  mounted.push({ hostKey, terminalId });

  return {
    container,
    unmount: mountTerminal(container, hostKey, terminalId, () => "fixture.local"),
  };
};

const press = (container: HTMLElement, init: KeyboardEventInit) => {
  const input = container.querySelector("textarea");

  if (input === null) throw new Error("the terminal has no input");
  input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
};

const evictHidden = (id: string) => {
  for (let i = 0; i < 4; i++) mount("host", `evict-replay-${i}`).unmount();
  expect(screen(id)).toBeNull();
};

beforeEach(() => {
  feeds.length = 0;
  sent.length = 0;
  standInBridge({
    // SAFETY: the fake answers every request the runtime sends with `null`, their output type.
    request: ((method: string, input: Readonly<Record<string, Field>>) => {
      sent.push({ method, input });

      return Promise.resolve({ ok: true, value: null });
    }) as PolarisApi["request"],
    // SAFETY: the runtime opens only `terminal` feeds, whose items are TerminalItems.
    subscribe: ((
      _kind: "terminal",
      input: { hostKey: string; terminalId: string },
      listener: SubscriptionListener<TerminalItem>
    ) => {
      feeds.push({ ...input, listener });

      return () => {};
    }) as PolarisApi["subscribe"],
    onAppEvent: () => () => undefined,
  });
});

afterEach(() => {
  for (const { hostKey, terminalId } of mounted.splice(0)) disposeTerminal(hostKey, terminalId);
  document.body.replaceChildren();
  standInBridge(null);
});

describe("scrollback replay gate (V-175)", () => {
  test.each([false, true])(
    "multi-chunk replay split inside UTF-8 and OSC ignores replayed accept;1 (evicted: %s)",
    async (evict) => {
      const id = `t-multichunk-replay-${evict}`;
      let container: HTMLElement;

      if (evict) {
        const original = mount("host", id);
        output(latestFeed(id), shellPrompt("git che", true), nonce);
        await until(() => completionOf("host", id)?.view().open === true, "initial");
        original.unmount();
        evictHidden(id);
        container = mount("host", id).container;
      } else {
        container = mount("host", id).container;
      }

      const feed = latestFeed(id);
      const fullReplay = bytes(`echo 🚀 é\r\n${shellPrompt("git che", true)}`);
      // Cut 1 splits the 4-byte 🚀 UTF-8 sequence; cut 2 splits inside OSC 6973;accept;1.
      const utf8Cut = fullReplay.indexOf(0xf0) + 2;
      const oscCut = Buffer.from(fullReplay).indexOf("6973;accept;1") + 5;

      outputBytes(feed, fullReplay.subarray(0, utf8Cut), nonce, fullReplay.byteLength);
      await until(() => screen(id)?.includes("echo") === true, "the first chunk parsed");
      outputBytes(feed, fullReplay.subarray(utf8Cut, oscCut));
      await until(() => screen(id)?.includes("🚀 é") === true, "the second chunk parsed");
      outputBytes(feed, fullReplay.subarray(oscCut));
      await parsedOutput(id, "git che");

      expect(completionOf("host", id)?.view().open).toBe(true);
      expect(completionOf("host", id)?.view().keys).toBe("none");
      press(container, { key: "Tab", keyCode: 9 });
      expect(typed(id)).toEqual(["\t"]);

      // Live output after the exact replayBytes boundary re-enables accept.
      output(feed, `\r\n${shellPrompt("git che", true)}`);
      await until(
        () =>
          completionOf("host", id)?.view().open === true &&
          completionOf("host", id)?.view().keys === "tabOrEnter",
        "live prompt after multi-chunk replay"
      );
      press(container, { key: "Tab", keyCode: 9 });
      expect(
        typed(id)
          .slice(1)
          .map((b) => decodeShellAcceptRequest(b, nonce))
      ).toEqual([{ expected: "git che", replacement: "git checkout", separator: true }]);
    }
  );

  test.each([
    ["without accept;1 passes Tab", false, "\t"],
    [
      "with accept;1 takes it",
      true,
      { expected: "git chec", replacement: "git checkout", separator: true },
    ],
  ] as const)(
    "a live prompt merged into the replay's chunk %s",
    async (_, announces, sentByTab) => {
      const id = `t-merged-replay-live-${announces}`;
      const { container } = mount("host", id);
      const feed = latestFeed(id);
      const replay = bytes(`🚀\r\n${shellPrompt("git che", true)}`);
      // Unless the live prompt announces accept;1 too, only the replay had it.
      const liveSuffix = bytes(`\r\n${shellPrompt("git chec", true, announces)}`);
      const merged = new Uint8Array(replay.byteLength + liveSuffix.byteLength);

      merged.set(replay, 0);
      merged.set(liveSuffix, replay.byteLength);
      outputBytes(feed, merged, nonce, replay.byteLength);
      await parsedOutput(id, "git chec");
      expect(completionOf("host", id)?.view().open).toBe(true);

      press(container, { key: "Tab", keyCode: 9 });
      expect(typed(id).map((data) => decodeShellAcceptRequest(data, nonce) ?? data)).toEqual([
        sentByTab,
      ]);
    }
  );

  test("older Daemon omitting replayBytes fails closed until authenticated 133;C/D then 133;A", async () => {
    const id = "t-legacy-daemon-replay";
    const { container } = mount("host", id);
    const feed = latestFeed(id);
    const commandEnd = `\x1b]133;D;0;polaris-nonce=${nonce}\x07`;

    // Attach replay includes historical 133;C, 133;D, accept;1 and 133;A, but omits replayBytes.
    output(feed, `${commandStart}${commandEnd}${shellPrompt("git che", true)}`, nonce, null);
    await parsedOutput(id, "git che");
    press(container, { key: "Tab", keyCode: 9 });
    expect(typed(id)).toEqual(["\t"]);

    // A later chunk without an authenticated 133;C/D after drain stays closed.
    output(feed, `\r\n${shellPrompt("git che", true)}`, undefined, null);
    await until(() => completionOf("host", id)?.view().open === true, "second chunk popup");
    press(container, { key: "Tab", keyCode: 9 });
    expect(typed(id)).toEqual(["\t", "\t"]);

    // An unauthenticated 133;C cannot unlock the gate either.
    output(feed, `\r\n\x1b]133;C\x07${shellPrompt("git che", true)}`, undefined, null);
    await until(() => completionOf("host", id)?.view().open === true, "forged C popup");
    press(container, { key: "Tab", keyCode: 9 });
    expect(typed(id)).toEqual(["\t", "\t", "\t"]);

    // An authenticated 133;D followed by a real new prompt (accept;1 + authenticated 133;A) unlocks accept.
    output(feed, `\r\n${commandEnd}${shellPrompt("git che", true)}`, undefined, null);
    await until(
      () =>
        completionOf("host", id)?.view().open === true &&
        completionOf("host", id)?.view().keys === "tabOrEnter",
      "real new prompt unlocks older Daemon"
    );
    press(container, { key: "Tab", keyCode: 9 });
    expect(
      typed(id)
        .slice(3)
        .map((b) => decodeShellAcceptRequest(b, nonce))
    ).toEqual([{ expected: "git che", replacement: "git checkout", separator: true }]);
  });
});
