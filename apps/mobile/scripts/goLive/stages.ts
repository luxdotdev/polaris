/**
 * Where a cold connect's time goes, read off the relay socket's own messages: no product code
 * records anything, so there is nothing to pay for when nobody measures.
 */
import { decodeDataFrame, decodeRelayControl } from "@polaris/protocol/relay";
import { readRecord, RecordType } from "@polaris/protocol/relay/party";
import { Option, Predicate } from "effect";

/** The moments a cold connect to one Host passes, in order. */
export const MARKS = [
  "start",
  "dial",
  "challenge",
  "ready",
  "presence",
  "init",
  "reply",
  "hello",
  "connected",
  "snapshot",
] as const;

export type Mark = (typeof MARKS)[number];

export type Marks = Partial<Record<Mark, number>>;

export interface Stage {
  readonly name: string;
  readonly from: Mark;
  readonly to: Mark;
}

export const STAGES: ReadonlyArray<Stage> = [
  { name: "start to dial", from: "start", to: "dial" },
  { name: "dial (TCP, TLS, upgrade, challenge)", from: "dial", to: "challenge" },
  { name: "auth to ready (Ed25519 proof)", from: "challenge", to: "ready" },
  { name: "presence", from: "ready", to: "presence" },
  { name: "Noise init (X25519, ML-KEM keygen)", from: "presence", to: "init" },
  { name: "Noise init to reply (Host encapsulates)", from: "init", to: "reply" },
  { name: "Noise finish (ML-KEM decapsulate)", from: "reply", to: "hello" },
  { name: "hello", from: "hello", to: "connected" },
  { name: "Snapshot", from: "connected", to: "snapshot" },
];

/** Each stage's time; throws when a mark is missing, so a changed protocol is noticed. */
export const stageTimes = (marks: Marks): ReadonlyArray<number> =>
  STAGES.map(({ from, to }) => {
    const [start, end] = [marks[from], marks[to]];

    if (start === undefined || end === undefined)
      throw new Error(`the connect never passed ${start === undefined ? from : to}`);

    return end - start;
  });

const controlMark = (text: string): Mark | null => {
  const message = Option.getOrNull(decodeRelayControl(text));

  if (message?.t === "challenge" || message?.t === "ready") return message.t;

  return message?.t === "presence" && message.online ? "presence" : null;
};

const recordType = (frame: Uint8Array): number | null => {
  const payload = Option.getOrNull(decodeDataFrame(frame))?.payload;

  return payload === undefined || payload.byteLength === 0 ? null : readRecord(payload).type;
};

/** What a WebSocket carries, as the DOM and Bun type it. */
type SocketData = string | ArrayBufferLike | ArrayBufferView | Blob;

export const receivedMark = (data: SocketData): Mark | null => {
  if (Predicate.isString(data)) return controlMark(data);

  return data instanceof ArrayBuffer && recordType(new Uint8Array(data)) === RecordType.Reply
    ? "reply"
    : null;
};

export const sentMark = (data: SocketData): Mark | null => {
  if (!(data instanceof Uint8Array)) return null;
  const type = recordType(data);

  if (type === RecordType.Init) return "init";

  return type === RecordType.Data ? "hello" : null;
};

export interface StageRecorder {
  /** Starts recording a connect into a new set of marks; the first of each kind counts. */
  readonly begin: () => Marks;
  readonly mark: (name: Mark) => void;
  readonly end: () => void;
  /** A dial is still open: its answer, or its refusal, is yet to come. */
  readonly dialling: () => boolean;
}

/** Puts a recording WebSocket in place of the global one. */
export const recordSockets = (now: () => number): StageRecorder => {
  let marks: Marks | null = null;
  const dialling = new Set<WebSocket>();

  const mark = (name: Mark | null) => {
    if (name !== null && marks !== null) marks[name] ??= now();
  };

  globalThis.WebSocket = class extends WebSocket {
    constructor(url: string | URL) {
      mark("dial");
      super(url);
      dialling.add(this);

      const answered = () => dialling.delete(this);

      this.addEventListener("open", answered);
      this.addEventListener("close", answered);
      this.addEventListener("message", (event: MessageEvent<SocketData>) => {
        if (marks !== null) mark(receivedMark(event.data));
      });
    }

    override send(data: Parameters<WebSocket["send"]>[0]) {
      if (marks !== null) mark(sentMark(data));
      super.send(data);
    }
  };

  return {
    begin: () => (marks = { start: now() }),
    mark,
    end: () => {
      marks = null;
    },
    dialling: () => dialling.size > 0,
  };
};
