/**
 * Runs the glasses app: feeds Hosts and the session on screen into the state,
 * turns glasses input into moves, carries out their acts through the SDK, and
 * draws every state on the glasses.
 */
import {
  CommandRejected,
  type HostView,
  NotFound,
  NotGranted,
  type PolarisClient,
} from "@polaris/sdk";
import type { Glasses } from "../glasses/bridge.ts";
import type { GlassesEvent } from "../glasses/input.ts";
import { rendererFor, RENDER_DELAY_MS } from "../glasses/renderer.ts";
import {
  type Act,
  type AppState,
  initialState,
  onHosts,
  onInput,
  onLastTurn,
  onNotice,
  onSendFailed,
  onTranscript,
  onVoiceFailed,
} from "../model/app.ts";
import { layout } from "../model/layout.ts";
import { DONE, type MenuAction } from "../model/menu.ts";
import type { SessionKey } from "../model/sessions.ts";
import { describeError } from "./errors.ts";
import { describeCause } from "./log.ts";
import { listen, type Listening } from "./voice.ts";

export interface AppOptions {
  readonly glasses: Glasses;
  /** Opens a client for these pairing strings. */
  readonly connect: (pairings: ReadonlyArray<string>) => Promise<PolarisClient>;
  readonly renderDelayMs?: number;
  /** Every Hosts update, for the phone's page. */
  readonly onHosts?: (hosts: ReadonlyArray<HostView>) => void;
  /** A line for the phone's connection log. */
  readonly log?: (line: string) => void;
}

/** How a Host's connection stands, as the log reports it. */
const linkOf = (view: HostView) => {
  if (view.error !== null) return `can't be shown: ${describeCause(view.error)}`;

  return view.connected ? `connected, ${view.sessions.length} agent sessions` : "reconnecting";
};

export interface App {
  /** Replaces the pairings and connects again. */
  readonly pair: (pairings: ReadonlyArray<string>) => Promise<void>;
  /** Drops the connections and opens them again, as after the WebView comes back. */
  readonly reconnect: () => Promise<void>;
  readonly state: () => AppState;
  /** Resolves once the current state is on the glasses. */
  readonly settled: () => Promise<void>;
  readonly close: () => Promise<void>;
}

const RECONNECTING = "Reconnecting. Send again in a moment.";

const keyString = (key: SessionKey) => `${key.hostId}/${key.sessionId}`;

/** A fresh commandId, from `getRandomValues` (WebViews may not be a secure context). */
const newCommandId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");

/** The Host decided these, so the command wasn't applied and a resend is a new command. */
const refused = (cause: unknown) =>
  cause instanceof CommandRejected || cause instanceof NotGranted || cause instanceof NotFound;

/** A Turn whose Send may have reached the Host; resending it reuses its commandId. */
interface Unsent {
  readonly key: string;
  readonly text: string;
  readonly commandId: string;
}

/** A failed Send waiting to return to its review; the newest Send of a session goes first. */
interface Parked {
  readonly seq: number;
  readonly key: SessionKey;
  readonly text: string;
  readonly requestId: string | null;
  /** Null for a Send of a replaced client: its return mustn't change the notice. */
  readonly notice: string | null;
  /** Set when the Send may have reached the Host, so a resend reuses it. */
  readonly commandId: string | null;
}

const reviewing = (state: AppState, unsent: Unsent) =>
  state.screen.kind === "voice" &&
  state.screen.voice.phase === "review" &&
  keyString(state.screen.key) === unsent.key &&
  state.screen.voice.finalText.trim() === unsent.text;

const screenKey = (state: AppState) => (state.screen.kind === "sessions" ? null : state.screen.key);

export const startApp = (options: AppOptions): App => {
  const { glasses } = options;
  const log = options.log ?? (() => undefined);
  const renderer = rendererFor(glasses, options.renderDelayMs ?? RENDER_DELAY_MS, log);
  const links = new Map<string, string>();
  let state = initialState(false);
  let pairings: ReadonlyArray<string> = [];
  let client: PolarisClient | null = null;
  let generation = 0;
  let closed = false;
  let detail: { readonly key: string; readonly stop: () => void } | null = null;
  let voice: Listening | null = null;
  let unsent: Unsent | null = null;
  let sends = 0;
  let pairing = 0;
  /** Sends in flight, by their number, with their session. */
  const inflight = new Map<number, string>();
  let parked: Array<Parked> = [];

  const hostName = (hostId: string) =>
    state.hosts.find((host) => host.hostId === hostId)?.hostName ?? "the host";

  const set = (next: AppState) => {
    if (closed) return;
    state = next;
    renderer.show(layout(state));
    followSession();

    if (state.screen.kind !== "voice" && voice !== null) {
      voice.cancel();
      voice = null;
    }
  };

  /** Keeps a feed on the session on screen, for its latest Turn's status. */
  const followSession = () => {
    const key = screenKey(state);
    const wanted = key === null ? null : keyString(key);

    if (detail?.key === wanted) return;
    detail?.stop();
    detail = null;

    if (key === null || wanted === null || client === null) return;

    const feed = client
      .subscribeSession(key.hostId, key.sessionId, { turnLimit: 1 })
      [Symbol.asyncIterator]();

    let live = true;

    detail = {
      key: wanted,
      stop: () => {
        live = false;
        void feed.return?.();
      },
    };

    void (async () => {
      for (let next = await feed.next(); live && next.done !== true; next = await feed.next()) {
        const status = next.value.turns.at(-1)?.turn.status;

        if (status !== undefined) set(onLastTurn(state, key, status));
      }
    })().catch((cause: unknown) => log(`the session feed failed: ${describeCause(cause)}`));
  };

  const notify = (notice: string) => set(onNotice(state, notice));

  const perform = (polaris: PolarisClient, key: SessionKey, action: MenuAction) => {
    const { hostId, sessionId } = key;

    switch (action.kind) {
      case "allow":
        return polaris.respondToApproval(hostId, sessionId, action.requestId, { kind: "allow" });
      case "deny":
        return polaris.respondToApproval(hostId, sessionId, action.requestId, { kind: "deny" });
      case "answer":
        return polaris.respondToApproval(hostId, sessionId, action.requestId, {
          kind: "answer",
          text: action.text,
        });
      case "interrupt":
        return polaris.interrupt(hostId, sessionId);
      case "continue":
        return polaris.continue(hostId, sessionId);
      case "reply":
        return polaris.sendTurn(hostId, sessionId, action.text);
      case "speak":
        return Promise.resolve();
    }
  };

  const attempt = (
    key: SessionKey,
    work: (polaris: PolarisClient) => Promise<void>,
    done: string,
    failed: (notice: string, cause: unknown) => void = notify
  ) => {
    if (client === null) return;
    const mine = generation;

    // A reply from a client that a reconnect replaced must not touch the new state.
    void work(client).then(
      () => {
        if (mine === generation) notify(done);
      },
      (cause: unknown) => {
        log(`${done} failed: ${describeCause(cause)}`);

        if (mine === generation) failed(describeError(cause, hostName(key.hostId)), cause);
      }
    );
  };

  /**
   * Returns the newest failed Send of the session on screen, unless a newer Send is in flight;
   * `quiet` keeps the notice, for a reply from a client a reconnect replaced.
   */
  const restoreParked = (quiet = false) => {
    if (state.screen.kind !== "session") return;
    const key = keyString(state.screen.key);
    const mine = parked.filter((entry) => keyString(entry.key) === key);

    const newest = mine.reduce<Parked | null>(
      (a, b) => (a === null || b.seq > a.seq ? b : a),
      null
    );

    if (newest === null) return;

    for (const [seq, of] of inflight) if (of === key && seq > newest.seq) return;
    parked = parked.filter((entry) => entry !== newest);
    const next = onSendFailed(state, newest.key, newest, newest.notice ?? "");

    if (newest.commandId !== null) unsent = { key, text: newest.text, commandId: newest.commandId };
    set(newest.notice === null || quiet ? { ...next, notice: state.notice } : next);
  };

  const sendFailed = (entry: Parked) => {
    parked.push(entry);
    restoreParked(entry.notice === null);

    // A newer review of this session owns the screen and its notice.
    const covered =
      state.screen.kind === "voice" && keyString(state.screen.key) === keyString(entry.key);

    if (entry.notice !== null && parked.includes(entry) && !covered) notify(entry.notice);
  };

  const sendVoice = (key: SessionKey, text: string, requestId: string | null) => {
    if (client === null) return;
    const id = keyString(key);

    const commandId =
      unsent?.key === id && unsent.text === text ? unsent.commandId : newCommandId();

    const seq = ++sends;

    const [gen, epoch] = [generation, pairing];

    unsent = null;
    inflight.set(seq, id);

    const work =
      requestId === null
        ? client.sendTurn(key.hostId, key.sessionId, text, { commandId })
        : client.respondToApproval(key.hostId, key.sessionId, requestId, { kind: "answer", text });

    const done = requestId === null ? "Sent" : "Answered";

    void work.then(
      () => {
        inflight.delete(seq);

        if (gen === generation) notify(done);
        restoreParked(gen !== generation);
      },
      (cause: unknown) => {
        inflight.delete(seq);
        log(`${done} failed: ${describeCause(cause)}`);

        if (epoch !== pairing) return;
        const notice = gen === generation ? describeError(cause, hostName(key.hostId)) : null;
        const ambiguous = requestId === null && !refused(cause);
        sendFailed({ seq, key, text, requestId, notice, commandId: ambiguous ? commandId : null });
      }
    );
  };

  const startListening = (key: SessionKey) => {
    voice?.cancel();

    if (client === null) return;

    // Only the current recording may change the screen; a cancelled one's late packets are dropped.
    const mine: Listening = listen(glasses, client, key.hostId, {
      heard: (transcript) => {
        if (voice !== mine) return;

        // A finished recording is over: a reconnect or late packet mustn't fail its review.
        if (transcript.finished) voice = null;
        set(onTranscript(state, transcript));
      },
      failed: (cause) => {
        log(`voice failed: ${describeCause(cause)}`);

        if (voice === mine) set(onVoiceFailed(state, describeError(cause, hostName(key.hostId))));
      },
    });

    voice = mine;
  };

  const run = (act: Act) => {
    switch (act.kind) {
      case "run":
        if (act.action.kind !== "speak")
          attempt(act.key, (p) => perform(p, act.key, act.action), DONE[act.action.kind]);

        return;
      case "listen":
        return startListening(act.key);
      case "stop-listening":
        return voice?.stop();
      case "cancel-voice":
        voice?.cancel();
        voice = null;

        return;
      case "send-voice":
        return sendVoice(act.key, act.text, act.requestId);
      case "exit":
        void glasses.exit();
    }
  };

  const onEvent = (event: GlassesEvent) => {
    if (event.kind === "audio") return voice?.push(event.pcm);

    if (event.kind === "exited") return void close();
    // Releases and cancellation remain available while BLE is drawing the next page.

    if ((event.kind === "click" || event.kind === "long-press") && !renderer.matches(layout(state)))
      return;
    const [next, act] = onInput(state, event);

    // Without a client, Send keeps the transcript on its review until the reconnect lands.
    if (act?.kind === "send-voice" && client === null) return set(onNotice(state, RECONNECTING));

    // Leaving the review of an unsent Turn ends its resends; recording the same words is a new Turn.
    if (unsent !== null && act?.kind !== "send-voice" && !reviewing(next, unsent)) unsent = null;
    set(next);

    if (act !== null) run(act);
    restoreParked();
  };

  const unsubscribe = glasses.onEvent(onEvent);

  const disconnect = async () => {
    voice?.cancel();

    if (voice !== null) set(onVoiceFailed(state, "Connection changed. Retry your reply."));
    voice = null;
    detail?.stop();
    detail = null;
    const old = client;

    client = null;
    await old?.close().catch(() => undefined);
  };

  const watchHosts = async (polaris: PolarisClient, mine: number) => {
    for await (const hosts of polaris.subscribeHosts()) {
      if (mine !== generation) return;

      for (const host of hosts) {
        const link = linkOf(host);

        if (links.get(host.hostId) !== link) log(`${host.hostName}: ${link}`);
        links.set(host.hostId, link);
      }

      // The phone page first: a glasses failure mustn't hide the Hosts from it.
      options.onHosts?.(hosts);
      set(onHosts(state, hosts));
    }
  };

  /** Resolves once connected (or refused); the Hosts feed runs on. */
  const connect = async () => {
    if (closed) return;
    const mine = ++generation;
    await disconnect();

    if (mine !== generation || closed || pairings.length === 0) return;
    links.clear();
    log(`connecting to ${pairings.length} host${pairings.length === 1 ? "" : "s"}`);

    try {
      const polaris = await options.connect(pairings);

      if (mine !== generation) return void polaris.close();
      client = polaris;
      followSession();
      void watchHosts(polaris, mine).then(
        () => mine === generation && log("the hosts feed ended"),
        (cause: unknown) => {
          log(`the hosts feed failed: ${describeCause(cause)}`);

          if (mine === generation) notify(describeError(cause, "the host"));
        }
      );
    } catch (error) {
      log(`couldn't connect: ${describeCause(error)}`);

      if (mine === generation) notify(describeError(error, "the host"));
    }
  };

  const close = async () => {
    closed = true;
    generation++;
    unsubscribe();
    renderer.close();
    await disconnect();
  };

  set(state);

  return {
    pair: (next) => {
      if (closed) return Promise.resolve();
      pairings = next;
      pairing++;
      parked = [];
      inflight.clear();
      set(initialState(next.length > 0));

      return connect();
    },
    reconnect: () => connect(),
    state: () => state,
    settled: () => renderer.settled(),
    close,
  };
};
