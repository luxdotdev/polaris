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

/** A sendTurn: its commandId and the review it was sent from. */
interface SentTurn {
  readonly commandId: string;
  readonly review: number;
}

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
  lostTranscriptCount: number;
  /** Turns the fake Host applied, each once per commandId, as the Daemon dedupes. */
  readonly applied: Map<string, number>;
  /** A review a transcript produced; resends of it share the number. */
  review: number;
  duplicateTurnCount: number;
  droppedTurnCount: number;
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
  const reviews = { current: 0 };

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
      sendTurn: (_host, _session, _text, options) =>
        deferAction({
          commandId: options?.commandId ?? `fresh-${counters.actionsStarted}`,
          review: reviews.current,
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
    lostTranscriptCount: 0,
    applied: new Map(),
    get review() {
      return reviews.current;
    },
    set review(n) {
      reviews.current = n;
    },
    duplicateTurnCount: 0,
    droppedTurnCount: 0,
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
    lostTranscriptCount: h.lostTranscriptCount,
    duplicateTurnCount: h.duplicateTurnCount,
    droppedTurnCount: h.droppedTurnCount,
  };
};

/** Applies a Turn once per commandId; a second Turn from one review is a duplicate. */
const commitTurn = (h: ControllerHarness, turn: SentTurn) => {
  const owner = h.applied.get(turn.commandId);

  if (owner === undefined) {
    if ([...h.applied.values()].includes(turn.review)) h.duplicateTurnCount++;
    h.applied.set(turn.commandId, turn.review);
  } else if (owner !== turn.review) h.droppedTurnCount++;
};

const isReview = (h: ControllerHarness) => {
  const { screen } = h.app.state();

  return screen.kind === "voice" && screen.voice.phase === "review";
};

/** Counts a new review when a transcript lands on one; a failed Send's return keeps its number. */
const trackReview = (h: ControllerHarness, wasReview: boolean) => {
  if (!wasReview && isReview(h)) h.review++;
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
  const wasReview = isReview(h);

  pushTranscript(target, {
    finalText: finished ? text : "",
    interimText: finished ? "" : text,
    finished,
  });

  await flushMicrotasks();
  await h.app.settled();
  trackReview(h, wasReview);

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
  const wasReview = isReview(h);
  target.failOnReturn = true;
  pushTranscript(target, { finalText: "ship it", interimText: "", finished: true });
  await flushMicrotasks();
  await h.app.settled();
  trackReview(h, wasReview);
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

const retryVoice = async (h: ControllerHarness) => {
  const st = h.app.state();

  if (st.screen.kind !== "voice") return;
  const retryIndex = st.screen.voice.phase === "review" ? 1 : 0;
  h.glasses.send({ kind: "click", index: retryIndex });
  await flushMicrotasks();
  await h.app.settled();
};

/** Taps Send while a reconnect has dropped the client: the transcript is sent or still in review. */
const sendDuringReconnect = async (h: ControllerHarness) => {
  const st = h.app.state();

  if (st.screen.kind !== "voice" || st.screen.voice.phase !== "review") return;
  const text = st.screen.voice.finalText;
  const { actionsStarted, moves } = h.counters;
  const reconnecting = h.app.reconnect();

  enterSettle(h);
  h.glasses.send({ kind: "click", index: 0 });
  await reconnecting;
  await flushMicrotasks();
  await h.app.settled();
  h.settling--;
  const after = h.app.state();
  const sent = h.counters.actionsStarted > actionsStarted;

  const kept =
    after.screen.kind === "voice" &&
    after.screen.voice.phase === "review" &&
    after.screen.voice.finalText === text;

  if (!sent && !kept && h.counters.moves === moves) h.lostTranscriptCount++;
};

/** Taps Send on the review on screen. */
const sendVoice = async (h: ControllerHarness) => {
  if (!isReview(h)) return;
  h.glasses.send({ kind: "click", index: 0 });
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
      h.glasses.send({ kind: "double-click" });
      await flushMicrotasks();
      await h.app.settled();
      break;
    case "voice-retry":
      await retryVoice(h);
      break;
    case "send-during-reconnect":
      await sendDuringReconnect(h);
      break;
  }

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
  maxSteps: 14,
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
      list.push(choice<Act>({ op: "start-voice" }, 3));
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
      list.push(choice<Act>({ op: "voice-transcript", finished: true, text: "ship it" }, 3));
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
      "reviewed-transcript-survives-reconnect",
      `Send during a reconnect dropped the reviewed transcript ${s.lostTranscriptCount} times`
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
