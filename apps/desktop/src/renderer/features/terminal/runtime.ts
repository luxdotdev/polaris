/**
 * xterm.js instances, one per Daemon terminal, kept alive while unmounted so
 * switching Workspaces back is instant; beyond `KEPT` hidden ones the oldest
 * is dropped (reattaching replays the Daemon's scrollback). WebGL renders.
 */
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import {
  announcesShellAccept,
  authenticateShellPayload,
  SHELL_BUFFER_OSC,
  SHELL_PROMPT_OSC,
  type TerminalId,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { clientPlatform } from "../../../shared/platform.ts";
import { polaris } from "../bridge.ts";
import { writeClipboard } from "../clipboard.ts";
import { clipboardKey } from "./clipboardKeys.ts";
import { type LinkHint, linkHinter, linkToOpen } from "./links.ts";
import { loaded } from "./loaded.ts";
import { attachCompletion } from "./completion/index.ts";
import { registerPromptReader } from "./prompt/index.ts";
import { parsePromptMark } from "./prompt/parse.ts";
import { applyStatus } from "./store.ts";
import { terminalTheme } from "./theme.ts";

declare global {
  interface Window {
    /** The smoke test reads what a terminal shows (WebGL leaves no text in the DOM). */
    __polarisTerminal?: { readonly text: (terminalId: string) => string | null };
  }
}

/** Hidden instances kept alive; each holds a WebGL context and its scrollback. */
const KEPT = 4;

const SCROLLBACK_LINES = 3000;

const RESIZE_DEBOUNCE_MS = 60;

interface TerminalState {
  readonly hostKey: string;
  readonly terminalId: string;
  /** One FIFO across all xterm instances attached to this terminal; null once forgotten. */
  pending: Array<Uint8Array> | null;
  sending: boolean;
  readonly heldKeys: Set<string>;
  /** True after eviction so remounting ignores replayed scrollback announcements. */
  evicted: boolean;
}

interface Instance {
  readonly hostKey: string;
  readonly terminalId: string;
  readonly term: Terminal;
  readonly fit: FitAddon;
  readonly element: HTMLDivElement;
  /** Its links' hover and leave, which show the shared hint. */
  readonly hint: LinkHint;
  webgl: WebglAddon | null;
  opened: boolean;
  mounted: boolean;
  lastUsed: number;
  /** Closes the feed; null when it isn't open. */
  unsubscribe: (() => void) | null;
  /** The feed ended with the connection; reattach once the Host is back. */
  dropped: boolean;
  resizeTimer: ReturnType<typeof setTimeout> | null;
  /** Stops its prompt reader. */
  stopPromptReader: (() => void) | null;
  /** Stops its replay gate's OSC observers. */
  stopReplayGate: (() => void) | null;
  readonly state: TerminalState;
  readonly hostName: () => string | null;
  /** Its Command Completion: the popup's keys, and the stop. */
  completion: ReturnType<typeof attachCompletion> | null;
}

const instances = new Map<string, Instance>();

const keyOf = (hostKey: string, terminalId: string) => `${hostKey}\u0000${terminalId}`;

/** A hidden terminal can outlive its xterm; its input queue and held keys must survive eviction. */
const terminalStates = new Map<string, TerminalState>();

const terminalStateOf = (hostKey: string, terminalId: string) => {
  const key = keyOf(hostKey, terminalId);
  const existing = terminalStates.get(key);

  if (existing !== undefined) return existing;

  const state: TerminalState = {
    hostKey,
    terminalId,
    pending: [],
    sending: false,
    heldKeys: new Set<string>(),
    evicted: false,
  };

  terminalStates.set(key, state);

  return state;
};

const forgetTerminal = (key: string) => {
  const state = terminalStates.get(key);

  if (state !== undefined) state.pending = null;
  terminalStates.delete(key);
};

const encoder = new TextEncoder();

const concat = (chunks: ReadonlyArray<Uint8Array>) => {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let offset = 0;

  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }

  return out;
};

const flushInput = (state: TerminalState) => {
  if (state.sending || state.pending === null || state.pending.length === 0) return;
  const data = concat(state.pending);

  state.pending = [];
  state.sending = true;
  void polaris()
    .request("terminal.input", {
      hostKey: state.hostKey,
      // SAFETY: terminal ids come from `terminal.open` answers, persisted as strings.
      terminalId: state.terminalId as TerminalId,
      data,
    })
    .finally(() => {
      state.sending = false;
      flushInput(state);
    });
};

const send = (state: TerminalState, data: Uint8Array) => {
  if (state.pending === null) return;
  state.pending.push(data);
  flushInput(state);
};

/**
 * Tracks whether xterm is still parsing scrollback replay (V-175): modern Daemons
 * send exact `replayBytes` (raw PTY bytes across any chunk splits); older Daemons
 * omit it and fail closed until an authenticated 133;A follows attach drain + 133;C/D.
 */
const createReplayGate = (
  term: Terminal,
  getNonce: () => string | undefined,
  isLive: () => boolean,
  onLegacyAccept: () => void
) => {
  let mode: "awaiting" | "known" | "legacy" = "awaiting";
  let replayRemaining = 0;
  let replayDone = false;
  let attachWritesPending = 0;
  let attachDrained = false;
  let sawCommandBoundary = false;
  let legacyLive = false;
  let pendingLegacyAccept = false;

  const writeKnown = (data: Uint8Array) => {
    if (replayRemaining <= 0) {
      term.write(data);

      return;
    }

    if (data.byteLength < replayRemaining) {
      replayRemaining -= data.byteLength;
      term.write(data);

      return;
    }

    const cut = replayRemaining;

    replayRemaining = 0;
    term.write(data.subarray(0, cut), () => {
      replayDone = true;
    });

    if (cut < data.byteLength) term.write(data.subarray(cut));
  };

  const writeLegacy = (data: Uint8Array) => {
    if (attachDrained) {
      term.write(data);

      return;
    }

    attachWritesPending++;
    term.write(data, () => {
      attachWritesPending--;

      if (attachWritesPending === 0) attachDrained = true;
    });
  };

  const subs = [
    term.parser.registerOscHandler(SHELL_BUFFER_OSC, (data) => {
      if (mode !== "legacy" || legacyLive || !isLive() || !attachDrained || !sawCommandBoundary)
        return false;
      const payload = authenticateShellPayload(data, getNonce());

      if (payload !== null && announcesShellAccept(payload)) pendingLegacyAccept = true;

      return false;
    }),
    term.parser.registerOscHandler(SHELL_PROMPT_OSC, (data) => {
      if (mode !== "legacy" || legacyLive || !isLive() || !attachDrained) return false;
      const payload = authenticateShellPayload(data, getNonce());
      const mark = payload === null ? null : parsePromptMark(payload);

      if (mark === "commandStart" || mark === "commandEnd") {
        sawCommandBoundary = true;
        pendingLegacyAccept = false;
      } else if (mark === "promptStart" && sawCommandBoundary) {
        legacyLive = true;

        if (pendingLegacyAccept) {
          pendingLegacyAccept = false;
          onLegacyAccept();
        }
      }

      return false;
    }),
  ];

  return {
    canStartPrompt: () =>
      isLive() && (mode === "known" ? replayDone : mode === "legacy" && legacyLive),
    write: (data: Uint8Array, replayBytes?: number) => {
      if (mode === "awaiting") {
        if (replayBytes !== undefined) {
          mode = "known";
          replayRemaining = replayBytes;
          replayDone = replayBytes === 0;
        } else {
          mode = "legacy";
        }
      }

      if (mode === "known") writeKnown(data);
      else writeLegacy(data);
    },
    dispose: () => {
      for (const sub of subs) sub.dispose();
    },
  };
};

const attach = (inst: Instance) => {
  const reattaching = inst.dropped || inst.state.evicted;
  inst.dropped = false;
  inst.state.evicted = false;
  inst.stopReplayGate?.();
  inst.completion?.dispose();
  inst.stopPromptReader?.();
  inst.term.reset();
  let nonce: string | undefined;
  let firstOutput = true;
  let live = true;

  const replayGate = createReplayGate(
    inst.term,
    () => nonce,
    () => live,
    () => inst.completion?.announceAccept()
  );

  inst.stopReplayGate = replayGate.dispose;
  inst.stopPromptReader = registerPromptReader(
    inst.hostKey,
    inst.terminalId,
    inst.term,
    () => nonce
  );
  inst.completion = attachCompletion(
    inst.hostKey,
    inst.terminalId,
    inst.term,
    (text) => send(inst.state, encoder.encode(text)),
    {
      heldKeys: inst.state.heldKeys,
      hostName: inst.hostName,
      canStartPrompt: replayGate.canStartPrompt,
    }
  );

  if (reattaching) inst.completion.suspend();

  const unsubscribe = polaris().subscribe(
    "terminal",
    // SAFETY: as in flushInput.
    { hostKey: inst.hostKey, terminalId: inst.terminalId as TerminalId },
    {
      items: (items) => {
        if (!live) return;

        for (const item of items) {
          if (Predicate.isTagged(item, "Output")) {
            if (firstOutput) {
              firstOutput = false;
              nonce = item.shellIntegrationNonce;

              if (nonce !== undefined) inst.completion?.setShellIntegrationNonce(nonce);
              replayGate.write(item.data, item.replayBytes);
            } else {
              replayGate.write(item.data);
            }
          } else {
            forgetTerminal(keyOf(inst.hostKey, inst.terminalId));
            applyStatus(inst.terminalId, { kind: "exited", code: item.code });
          }
        }
      },
      end: (error) => {
        if (!live) return;
        live = false;
        inst.unsubscribe = null;

        if (error === null || error.code === "NotFound") {
          forgetTerminal(keyOf(inst.hostKey, inst.terminalId));

          if (error !== null)
            applyStatus(inst.terminalId, { kind: "exited", code: null, lost: true });
        } else {
          inst.dropped = true;
          inst.completion?.suspend();
        }
      },
    }
  );

  if (live)
    inst.unsubscribe = () => {
      live = false;
      unsubscribe();
    };
  else unsubscribe();
};

const resize = (inst: Instance, cols: number, rows: number) => {
  if (inst.resizeTimer !== null) clearTimeout(inst.resizeTimer);
  inst.resizeTimer = setTimeout(() => {
    inst.resizeTimer = null;
    void polaris().request("terminal.resize", {
      hostKey: inst.hostKey,
      // SAFETY: as in flushInput.
      terminalId: inst.terminalId as TerminalId,
      cols,
      rows,
    });
  }, RESIZE_DEBOUNCE_MS);
};

/** Opens a clicked link (plain URL or OSC 8) in the browser when the click asks for it. */
const openLink = (event: MouseEvent, text: string) => {
  const url = linkToOpen(event, text, clientPlatform());

  if (url !== null) void polaris().request("shell.openExternal", { url });
};

/** SF Mono, then the token's stack; a Nerd Font, when installed, draws prompt glyphs SF Mono lacks. */
const monoFamily = () => {
  const token = getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim();

  return `"SF Mono", SFMono-Regular, ${token === "" ? "ui-monospace, Menlo" : token}, "Symbols Nerd Font Mono", monospace`;
};

/** One hint for every terminal: only one link is under the pointer at a time. */
const hints = linkHinter(clientPlatform);

const create = (hostKey: string, terminalId: string, hostName: () => string | null): Instance => {
  const hint = hints.of(keyOf(hostKey, terminalId));

  const term = new Terminal({
    allowProposedApi: true,
    fontFamily: monoFamily(),
    fontSize: 12,
    lineHeight: 16 / 12,
    letterSpacing: 0,
    cursorBlink: false,
    cursorStyle: "bar",
    cursorInactiveStyle: "outline",
    scrollback: SCROLLBACK_LINES,
    macOptionIsMeta: true,
    macOptionClickForcesSelection: true,
    drawBoldTextInBrightColors: false,
    fontWeight: 400,
    fontWeightBold: 500,
    theme: terminalTheme(),
    linkHandler: { activate: openLink, ...hint },
  });

  const fit = new FitAddon();
  const element = document.createElement("div");

  element.className = "h-full w-full";
  term.loadAddon(fit);
  term.loadAddon(new Unicode11Addon());
  term.loadAddon(new WebLinksAddon(openLink, hint));
  term.unicode.activeVersion = "11";

  const inst: Instance = {
    hostKey,
    terminalId,
    term,
    fit,
    element,
    hint,
    webgl: null,
    opened: false,
    mounted: false,
    lastUsed: performance.now(),
    unsubscribe: null,
    dropped: false,
    resizeTimer: null,
    stopPromptReader: null,
    stopReplayGate: null,
    state: terminalStateOf(hostKey, terminalId),
    hostName,
    completion: null,
  };

  const platform = clientPlatform();

  // Windows: copy and paste keys of their own; false keeps them from the shell.
  term.attachCustomKeyEventHandler((event) => {
    if (inst.completion?.handleKey(event) === true) return false;

    const action = clipboardKey(event, platform);

    if (action === null) return true;

    // Not also a shell shortcut: Ctrl+Shift+V is Markdown preview off macOS.
    event.stopPropagation();

    if (event.type === "keydown") {
      if (action === "copy" && term.hasSelection()) void writeClipboard(term.getSelection());

      // Main pastes into the focused xterm textarea, which sends it as typed input.
      if (action === "paste") void polaris().request("edit.run", { action: "paste" });
    }

    return false;
  });
  term.onData((data) => send(inst.state, encoder.encode(data)));
  term.onBinary((data) =>
    send(
      inst.state,
      Uint8Array.from(data, (c) => c.charCodeAt(0) & 0xff)
    )
  );
  term.onResize(({ cols, rows }) => resize(inst, cols, rows));
  attach(inst);

  return inst;
};

const loadWebgl = (inst: Instance) => {
  if (inst.webgl !== null) return;

  try {
    const webgl = new WebglAddon();

    webgl.onContextLoss(() => {
      webgl.dispose();
      inst.webgl = null;
    });
    inst.term.loadAddon(webgl);
    inst.webgl = webgl;
  } catch {
    // No WebGL (a GPU blocklist, a lost context): xterm's DOM renderer takes over.
    inst.webgl = null;
  }
};

const dispose = (inst: Instance) => {
  inst.unsubscribe?.();
  hints.clear(keyOf(inst.hostKey, inst.terminalId));

  if (inst.resizeTimer !== null) clearTimeout(inst.resizeTimer);
  inst.stopReplayGate?.();
  inst.completion?.dispose();
  inst.stopPromptReader?.();
  inst.term.dispose();
  instances.delete(keyOf(inst.hostKey, inst.terminalId));
};

const evict = () => {
  const hidden = [...instances.values()]
    .filter((i) => !i.mounted)
    .sort((a, b) => b.lastUsed - a.lastUsed);

  for (const inst of hidden.slice(KEPT)) {
    inst.state.evicted = true;
    dispose(inst);
  }
};

/** Fits the terminal to its container; call when the container's size changes. */
export const fitTerminal = (hostKey: string, terminalId: string) => {
  const inst = instances.get(keyOf(hostKey, terminalId));

  if (inst?.mounted === true) inst.fit.fit();
};

/** Puts the terminal into `container` (creating and attaching it once); returns the unmount. */
export const mountTerminal = (
  container: HTMLElement,
  hostKey: string,
  terminalId: string,
  hostName: () => string | null = () => null
) => {
  const key = keyOf(hostKey, terminalId);
  const inst = instances.get(key) ?? create(hostKey, terminalId, hostName);

  instances.set(key, inst);
  container.append(inst.element);
  inst.mounted = true;

  if (!inst.opened) {
    inst.term.open(inst.element);
    inst.opened = true;
    loadWebgl(inst);
  }

  inst.fit.fit();

  return () => {
    inst.element.remove();
    hints.clear(key);
    inst.mounted = false;
    inst.lastUsed = performance.now();
    evict();
  };
};

export const focusTerminal = (hostKey: string, terminalId: string) =>
  instances.get(keyOf(hostKey, terminalId))?.term.focus();

/** Forgets a terminal the user closed (or that was replaced by a reopen). */
export const disposeTerminal = (hostKey: string, terminalId: string) => {
  const key = keyOf(hostKey, terminalId);
  const inst = instances.get(key);
  forgetTerminal(key);

  if (inst !== undefined) dispose(inst);
};

/** Reattaches the feeds that ended when the Host's connection dropped. */
export const reattachDropped = (hostKey: string) => {
  for (const inst of instances.values())
    if (inst.hostKey === hostKey && inst.dropped && inst.unsubscribe === null) attach(inst);
};

/** The theme follows the appearance: `data-theme` on the root, or the system's. */
const retheme = () => {
  if (instances.size === 0) return;
  const theme = terminalTheme();

  for (const inst of instances.values()) inst.term.options.theme = theme;
};

/** The link hover a terminal's xterm calls, for tests: happy-dom has no cells to hover. */
export const linkHintOf = (hostKey: string, terminalId: string) =>
  instances.get(keyOf(hostKey, terminalId))?.hint;

const termOf = (hostKey: string, terminalId: string) =>
  instances.get(keyOf(hostKey, terminalId))?.term;

loaded.runtime = {
  disposeTerminal,
  reattachDropped,
  focusTerminal,
  selection: (hostKey, terminalId) => termOf(hostKey, terminalId)?.getSelection() ?? "",
  selectAll: (hostKey, terminalId) => termOf(hostKey, terminalId)?.selectAll(),
  clear: (hostKey, terminalId) => termOf(hostKey, terminalId)?.clear(),
};

if ("document" in globalThis) {
  new MutationObserver(retheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", retheme);

  window.__polarisTerminal = {
    text: (terminalId) => {
      const inst = [...instances.values()].find((i) => i.terminalId === terminalId);

      if (inst === undefined) return null;
      const buffer = inst.term.buffer.active;
      const lines: Array<string> = [];

      for (let y = 0; y < buffer.length; y++)
        lines.push(buffer.getLine(y)?.translateToString(true) ?? "");

      return lines.join("\n");
    },
  };
}
