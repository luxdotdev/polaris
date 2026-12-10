import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { CommandId } from "@polaris/protocol";
import {
  CommandRejected,
  type HostView,
  HostUnreachable,
  type PolarisClient,
  type Transcript,
} from "@polaris/sdk";
import { fakeGlasses, type FakeGlasses } from "../glasses/fake.testing.ts";
import { approval, entry, host as hostView, session } from "../model/fixtures.testing.ts";
import { type App, startApp } from "./controller.ts";

type Act =
  | { readonly op: "pair" }
  | { readonly op: "reconnect" }
  | { readonly op: "open-session" }
  | { readonly op: "allow-approval" }
  | { readonly op: "finish-action"; readonly outcome: Outcome }
  | { readonly op: "voice-send" }
  | { readonly op: "start-voice" }
  | { readonly op: "voice-transcript"; readonly finished: boolean; readonly text: string }
  | { readonly op: "voice-audio" }
  | { readonly op: "voice-return-fail" }
  | { readonly op: "voice-cancel" }
  | { readonly op: "voice-retry" }
  | { readonly op: "send-during-reconnect" };

/** How the Host answers an RPC: `lost` commits the command and loses the reply. */
type Outcome = "ok" | "unreachable" | "lost" | "refused";

/** A Turn's session and words. */
interface Payload {
  readonly session: string;
  readonly text: string;
}

/** A sendTurn: its commandId, what it carried, and the review on screen when Send was tapped. */
interface SentTurn {
  readonly commandId: string;
  readonly payload: Payload;
  readonly tapped: Payload | null;
}

const keyOf = (payload: Payload) => `${payload.session}\u0000${payload.text}`;

interface PendingAction {
  readonly gen: number;
  readonly turn: SentTurn | null;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

interface PendingVoice {
  readonly gen: number;
  readonly voiceId: number;
  readonly queue: Array<IteratorResult<Transcript>>;
  waiter: PromiseWithResolvers<IteratorResult<Transcript>> | null;
  closed: boolean;
  failOnReturn: boolean;
}

interface Snap {
  readonly screenKind: string;
  readonly voicePhase: string | null;
  readonly notice: string | null;
  readonly micOn: boolean;
  readonly pendingActions: number;
  readonly pendingVoices: number;
  readonly staleNoticeCount: number;
  readonly reviewCorruptedCount: number;
  readonly staleVoiceMutationCount: number;
  readonly lostTranscriptCount: number;
  readonly duplicateTurnCount: number;
  readonly droppedTurnCount: number;
  readonly mixedPayloadCount: number;
}

interface ControllerHarness {
  readonly glasses: FakeGlasses;
  readonly app: App;
  readonly pendingActions: Array<PendingAction>;
  readonly pendingVoices: Array<PendingVoice>;
  currentGen: number;
  currentVoiceId: number;
  /** Settles and Sends in flight; a notice change while they overlap can't be attributed. */
  settling: number;
  settleOverlapped: boolean;
  staleNoticeCount: number;
  reviewCorruptedCount: number;
  staleVoiceMutationCount: number;
  /** Turns the fake Host applied, each once per commandId, as the Daemon dedupes. */
  readonly applied: Map<string, Payload>;
  /** Reviewed words not yet applied, nor discarded by the user: on screen, in flight or parked. */
  readonly owed: Map<string, Payload>;
  /** The review on screen while Send is tapped. */
  tapped: Payload | null;
  /** Numbers each finished transcript, so every recording's words are distinct. */
  transcripts: number;
  duplicateTurnCount: number;
  droppedTurnCount: number;
  mixedPayloadCount: number;
  /** RPCs ever started, and glasses moves or pairings that may discard a review on purpose. */
  readonly counters: { actionsStarted: number; moves: number };
}

const CONNECTION_CHANGED = "Connection changed. Retry your reply.";

const flushMicrotasks = async () => {
  for (let i = 0; i < 16; i++) await Promise.resolve();
};

const sampleViews = (): ReadonlyArray<HostView> => [
  hostView("h1", [entry(session("s1", "idle"), [approval("a1", "s1")])]),
];

const makeIterator = (voice: PendingVoice): AsyncIterator<Transcript> => ({
  next: () => {
    const queued = voice.queue.shift();

    if (queued !== undefined) return Promise.resolve(queued);

    if (voice.closed) return Promise.resolve({ done: true, value: undefined });
    voice.waiter = Promise.withResolvers<IteratorResult<Transcript>>();

    return voice.waiter.promise;
  },
  return: async () => {
    voice.closed = true;

    if (voice.waiter !== null) {
      const w = voice.waiter;
      voice.waiter = null;
      w.resolve({ done: true, value: undefined });
    }

    if (voice.failOnReturn) throw new Error("transcribe stream close failed");

    return { done: true, value: undefined };
  },
});

const pushTranscript = (voice: PendingVoice, transcript: Transcript) => {
  const item: IteratorResult<Transcript> = { done: false, value: transcript };

  if (voice.waiter !== null) {
    const w = voice.waiter;
    voice.waiter = null;
    w.resolve(item);
  } else voice.queue.push(item);
};

const createHarness = async (): Promise<ControllerHarness> => {
  const glasses = fakeGlasses();
  const pendingActions: Array<PendingAction> = [];
  const pendingVoices: Array<PendingVoice> = [];
  const counters = { currentGen: 0, currentVoiceId: 0, actionsStarted: 0, moves: 0 };

  /** The review on screen while Send is tapped. */
  interface Tapping {
    current: Payload | null;
  }

  const tapping: Tapping = { current: null };

  const makeClient = (gen: number): PolarisClient => {
    const deferAction = (turn: SentTurn | null = null) => {
      const d = Promise.withResolvers<void>();
      counters.actionsStarted++;
      pendingActions.push({ gen, turn, resolve: d.resolve, reject: d.reject });

      return d.promise;
    };

    return {
      hosts: [],
      connect: async () => {
        throw new Error("unexpected connect");
      },
      subscribeHost: async function* () {
        yield* sampleViews();
      },
      subscribeHosts: async function* () {
        yield sampleViews();
      },
      subscribeSession: async function* () {},
      sendTurn: (_host, sessionId, text, options) =>
        deferAction({
          commandId: options?.commandId ?? `fresh-${counters.actionsStarted}`,
          payload: { session: sessionId, text },
          tapped: tapping.current,
        }),
      respondToApproval: () => deferAction(),
      interrupt: () => deferAction(),
      continue: () => deferAction(),
      startSession: async () => {
        throw new Error("unexpected startSession");
      },
      close: async () => undefined,
      transcribe: () => {
        const voiceId = ++counters.currentVoiceId;

        const voice: PendingVoice = {
          gen,
          voiceId,
          queue: [],
          waiter: null,
          closed: false,
          failOnReturn: false,
        };

        pendingVoices.push(voice);

        return { [Symbol.asyncIterator]: () => makeIterator(voice) };
      },
    };
  };

  const app = startApp({
    glasses,
    renderDelayMs: 0,
    connect: async () => makeClient(++counters.currentGen),
  });

  const harness: ControllerHarness = {
    glasses,
    app,
    pendingActions,
    pendingVoices,
    get currentGen() {
      return counters.currentGen;
    },
    set currentGen(n) {
      counters.currentGen = n;
    },
    get currentVoiceId() {
      return counters.currentVoiceId;
    },
    set currentVoiceId(n) {
      counters.currentVoiceId = n;
    },
    settling: 0,
    settleOverlapped: false,
    staleNoticeCount: 0,
    reviewCorruptedCount: 0,
    staleVoiceMutationCount: 0,
    applied: new Map(),
    owed: new Map(),
    get tapped() {
      return tapping.current;
    },
    set tapped(payload) {
      tapping.current = payload;
    },
    transcripts: 0,
    duplicateTurnCount: 0,
    droppedTurnCount: 0,
    mixedPayloadCount: 0,
    counters,
  };

  await app.pair(["p0"]);
  await app.settled();
  await flushMicrotasks();

  return harness;
};

const snapshotOf = (h: ControllerHarness): Snap => {
  const st = h.app.state();

  return {
    screenKind: st.screen.kind,
    voicePhase: st.screen.kind === "voice" ? st.screen.voice.phase : null,
    notice: st.notice,
    micOn: h.glasses.microphoneOn(),
    pendingActions: h.pendingActions.length,
    pendingVoices: h.pendingVoices.filter((v) => !v.closed).length,
    staleNoticeCount: h.staleNoticeCount,
    reviewCorruptedCount: h.reviewCorruptedCount,
    staleVoiceMutationCount: h.staleVoiceMutationCount,
    lostTranscriptCount: lostWords(h),
    duplicateTurnCount: h.duplicateTurnCount,
    droppedTurnCount: h.droppedTurnCount,
    mixedPayloadCount: h.mixedPayloadCount,
  };
};

/**
 * Reviewed words that can no longer come back: nothing is in flight and the session screen
 * is up, where a parked failure would already have returned to its review.
 */
const lostWords = (h: ControllerHarness) =>
  h.pendingActions.length === 0 && h.app.state().screen.kind === "session" ? h.owed.size : 0;

/** Applies a Turn once per commandId, as the Daemon does, and checks it carries its review. */
const commitTurn = (h: ControllerHarness, turn: SentTurn) => {
  const { payload } = turn;
  const owner = h.applied.get(turn.commandId);

  if (turn.tapped === null || keyOf(turn.tapped) !== keyOf(payload)) h.mixedPayloadCount++;

  if (owner === undefined) {
    if ([...h.applied.values()].some((p) => keyOf(p) === keyOf(payload))) h.duplicateTurnCount++;
    h.applied.set(turn.commandId, payload);
    h.owed.delete(keyOf(payload));
  } else if (keyOf(owner) !== keyOf(payload)) h.droppedTurnCount++;
  else h.owed.delete(keyOf(payload));
};

/** The review on screen, as its session and words. */
const reviewOnScreen = (h: ControllerHarness): Payload | null => {
  const { screen } = h.app.state();

  return screen.kind === "voice" && screen.voice.phase === "review"
    ? { session: screen.key.sessionId, text: screen.voice.finalText.trim() }
    : null;
};

const isReview = (h: ControllerHarness) => reviewOnScreen(h) !== null;

/** Words on a review are owed until the Host applies them or the user discards them. */
const noteReview = (h: ControllerHarness) => {
  const review = reviewOnScreen(h);

  if (review === null) return;
  const applied = [...h.applied.values()].some((p) => keyOf(p) === keyOf(review));

  if (!applied) h.owed.set(keyOf(review), review);
};

const rejection = (outcome: Outcome, turn: SentTurn | null) =>
  outcome === "refused"
    ? new CommandRejected({
        commandId: CommandId.make(turn?.commandId ?? "none"),
        reason: "The session is busy",
      })
    : new HostUnreachable({ hostId: "h1", detail: "socket closed" });

const enterSettle = (h: ControllerHarness) => {
  h.settleOverlapped = h.settling++ > 0;
};

const settlePendingAction = async (h: ControllerHarness, outcome: Outcome) => {
  const next = h.pendingActions.shift();

  if (next === undefined) return;
  const beforeNotice = h.app.state().notice;
  const stale = next.gen < h.currentGen;
  const { moves } = h.counters;

  enterSettle(h);

  // An applied commandId replays its receipt, so the Host can't refuse it any more.
  const replayed = next.turn !== null && h.applied.has(next.turn.commandId);
  const answer = replayed && outcome === "refused" ? "ok" : outcome;

  if (next.turn !== null && (answer === "ok" || answer === "lost")) commitTurn(h, next.turn);

  if (answer === "ok") next.resolve();
  else next.reject(rejection(answer, next.turn));
  await flushMicrotasks();
  await h.app.settled();
  h.settling--;

  // A glasses move in parallel may change the notice itself.
  const overlapped = h.settleOverlapped || h.counters.moves !== moves;

  if (stale && !overlapped && h.app.state().notice !== beforeNotice) h.staleNoticeCount++;
};

const deliverTranscript = async (h: ControllerHarness, finished: boolean, text: string) => {
  const target = h.pendingVoices.find((v) => !v.closed);

  if (target === undefined) return;
  const before = h.app.state();
  const stale = target.voiceId < h.currentVoiceId;

  pushTranscript(target, {
    finalText: finished ? `${text} ${++h.transcripts}` : "",
    interimText: finished ? "" : text,
    finished,
  });

  await flushMicrotasks();
  await h.app.settled();

  if (stale && h.app.state() !== before) h.staleVoiceMutationCount++;
};

const sendVoiceAudio = async (h: ControllerHarness) => {
  const before = h.app.state();
  const wasReview = before.screen.kind === "voice" && before.screen.voice.phase === "review";
  h.glasses.send({ kind: "audio", pcm: new Uint8Array(64) });
  await flushMicrotasks();
  await h.app.settled();
  const after = h.app.state();

  if (wasReview && after.screen.kind === "voice" && after.screen.voice.phase === "failed")
    h.reviewCorruptedCount++;
};

const failVoiceReturn = async (h: ControllerHarness) => {
  const target = h.pendingVoices.find((v) => !v.closed);

  if (target === undefined) return;
  target.failOnReturn = true;
  pushTranscript(target, {
    finalText: `ship it ${++h.transcripts}`,
    interimText: "",
    finished: true,
  });
  await flushMicrotasks();
  await h.app.settled();
  const after = h.app.state();

  // A concurrent reconnect may legitimately fail the recording before its transcript lands.
  if (
    after.screen.kind === "voice" &&
    after.screen.voice.phase === "failed" &&
    after.screen.voice.error !== CONNECTION_CHANGED
  )
    h.reviewCorruptedCount++;
};

const allowApproval = async (h: ControllerHarness) => {
  if (h.app.state().screen.kind !== "session") return;
  h.glasses.send({ kind: "click", index: 0 });
  await h.app.settled();
  h.glasses.send({ kind: "click", index: 0 });
  await h.app.settled();
  await flushMicrotasks();
};

/** Runs a glasses move that leaves the review on screen; its words are discarded on purpose. */
const discardReview = async (h: ControllerHarness, move: () => void) => {
  const review = reviewOnScreen(h);

  move();
  await flushMicrotasks();
  await h.app.settled();

  if (review !== null && reviewOnScreen(h)?.text !== review.text) h.owed.delete(keyOf(review));
};

const retryVoice = async (h: ControllerHarness) => {
  const st = h.app.state();

  if (st.screen.kind !== "voice") return;
  const retryIndex = st.screen.voice.phase === "review" ? 1 : 0;
  await discardReview(h, () => h.glasses.send({ kind: "click", index: retryIndex }));
};

/** Taps Send on the review on screen, noting it as the review the Turn must carry. */
const tapSend = (h: ControllerHarness) => {
  h.tapped = reviewOnScreen(h);
  h.glasses.send({ kind: "click", index: 0 });
  h.tapped = null;
};

/** Taps Send while a reconnect has dropped the client; the owed words check the outcome. */
const sendDuringReconnect = async (h: ControllerHarness) => {
  if (!isReview(h)) return;
  const reconnecting = h.app.reconnect();

  enterSettle(h);
  tapSend(h);
  await reconnecting;
  await flushMicrotasks();
  await h.app.settled();
  h.settling--;
};

const sendVoice = async (h: ControllerHarness) => {
  if (!isReview(h)) return;
  tapSend(h);
  await flushMicrotasks();
  await h.app.settled();
};

const MOVES = new Set<Act["op"]>([
  "pair",
  "open-session",
  "allow-approval",
  "start-voice",
  "voice-cancel",
  "voice-retry",
  "voice-send",
]);

const perform = async (h: ControllerHarness, a: Act): Promise<Snap> => {
  if (MOVES.has(a.op)) h.counters.moves++;

  switch (a.op) {
    case "pair":
      // A new pairing starts over: reviewed words from the old one are dropped on purpose.
      h.owed.clear();
      await h.app.pair([`p${h.currentGen + 1}`]);
      await h.app.settled();
      await flushMicrotasks();
      break;
    case "reconnect":
      await h.app.reconnect();
      await h.app.settled();
      await flushMicrotasks();
      break;
    case "open-session":
      h.glasses.send({ kind: "click", index: 0 });
      await h.app.settled();
      await flushMicrotasks();
      break;
    case "allow-approval":
      await allowApproval(h);
      break;
    case "finish-action":
      await settlePendingAction(h, a.outcome);
      break;
    case "voice-send":
      await sendVoice(h);
      break;
    case "start-voice":
      if (h.app.state().screen.kind === "session") {
        h.glasses.send({ kind: "long-press" });
        await flushMicrotasks();
        await h.app.settled();
      }

      break;
    case "voice-transcript":
      await deliverTranscript(h, a.finished, a.text);
      break;
    case "voice-audio":
      await sendVoiceAudio(h);
      break;
    case "voice-return-fail":
      await failVoiceReturn(h);
      break;
    case "voice-cancel":
      await discardReview(h, () => h.glasses.send({ kind: "double-click" }));
      break;
    case "voice-retry":
      await retryVoice(h);
      break;
    case "send-during-reconnect":
      await sendDuringReconnect(h);
      break;
  }

  noteReview(h);

  return snapshotOf(h);
};

const controllerHost = host<ControllerHarness, Act, Snap, Snap>({
  open: () => createHarness(),
  act: (h, a) => perform(h, a),
  observe: (h) => snapshotOf(h),
  close: async (h) => {
    for (const a of h.pendingActions.splice(0)) a.reject(new Error("teardown"));
    await h.app.close();
  },
});

export default test<Act, undefined, { g2: typeof controllerHost }>({
  id: "even-g2-controller",
  maxSteps: 24,
  concurrency: 2,
  hosts: { g2: controllerHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.g2;

    const list: Array<Choice<Act>> = [
      choice<Act>({ op: "reconnect" }, 2),
      choice<Act>({ op: "pair" }, 1),
    ];

    if (s.screenKind === "sessions") list.push(choice<Act>({ op: "open-session" }, 4));

    if (s.screenKind === "session") {
      list.push(choice<Act>({ op: "allow-approval" }, 3));
      list.push(choice<Act>({ op: "start-voice" }, 5));
    }

    if (s.pendingActions > 0) {
      list.push(choice<Act>({ op: "finish-action", outcome: "ok" }, 3));
      list.push(choice<Act>({ op: "finish-action", outcome: "unreachable" }, 1));
      list.push(choice<Act>({ op: "finish-action", outcome: "lost" }, 4));
      list.push(choice<Act>({ op: "finish-action", outcome: "refused" }, 1));
    }

    if (s.screenKind === "voice") {
      list.push(choice<Act>({ op: "voice-audio" }, 2));
      list.push(choice<Act>({ op: "voice-cancel" }, 1));

      if (s.voicePhase === "review" || s.voicePhase === "failed")
        list.push(choice<Act>({ op: "voice-retry" }, 2));

      if (s.voicePhase === "review") {
        list.push(choice<Act>({ op: "send-during-reconnect" }, 2));
        list.push(choice<Act>({ op: "voice-send" }, 5));
      }
    }

    if (s.pendingVoices > 0) {
      list.push(choice<Act>({ op: "voice-transcript", finished: false, text: "hi" }, 2));
      list.push(choice<Act>({ op: "voice-transcript", finished: true, text: "ship it" }, 5));
      list.push(choice<Act>({ op: "voice-return-fail" }, 2));
    }

    return list;
  },
  act(w, a) {
    w.hosts.g2.send(a);
  },
  check(w) {
    const s = w.snapshots.g2;

    assert(
      s.staleNoticeCount === 0,
      "no-stale-action-notice",
      `old client action mutated notice ${s.staleNoticeCount} times after reconnect`
    );
    assert(
      s.reviewCorruptedCount === 0,
      "no-post-review-voice-corruption",
      `finished review screen corrupted into failed ${s.reviewCorruptedCount} times`
    );
    assert(
      s.staleVoiceMutationCount === 0,
      "no-stale-voice-mutation",
      `stale voice mutated state ${s.staleVoiceMutationCount} times`
    );
    assert(
      s.lostTranscriptCount === 0,
      "unsent-words-never-lost",
      `${s.lostTranscriptCount} reviewed transcripts are neither sent, on screen nor waiting`
    );
    assert(
      s.mixedPayloadCount === 0,
      "turn-carries-its-review",
      `an applied Turn differed from the review sent on its session ${s.mixedPayloadCount} times`
    );

    assert(
      s.duplicateTurnCount === 0,
      "one-turn-per-review",
      `a resent review reached the Host as a second Turn ${s.duplicateTurnCount} times`
    );
    assert(
      s.droppedTurnCount === 0,
      "turn-attributed-to-its-command-id",
      `a new review reused an applied commandId and was dropped ${s.droppedTurnCount} times`
    );

    if (s.screenKind !== "voice" || s.voicePhase === "review" || s.voicePhase === "failed") {
      assert(
        !s.micOn,
        "microphone-off-when-not-listening",
        `mic stayed on during screen=${s.screenKind} voicePhase=${String(s.voicePhase)}`
      );
    }
  },
});
