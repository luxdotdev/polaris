/**
 * The plain API, for Extensions that don't use Effect: Promises for calls,
 * async iterators for feeds. Errors are the same classes the Effect API fails
 * with (`NotGranted`, `HostUnreachable`…), thrown or rejected.
 */
import type { HostInfo } from "@polaris/protocol";
import { Data, Effect, Exit, Scope, Stream } from "effect";
import type { ApprovalRef, ApprovalResponse } from "./approvals.ts";
import {
  type InterruptOptions,
  openPolaris,
  type Polaris,
  type PolarisOptions,
  type SendTurnOptions,
  type StartSessionInput,
  type SubscribeSessionOptions,
} from "./client.ts";
import type { OpenTransport } from "./connection.ts";
import type { HostView } from "./hostView.ts";
import type { HostEntry } from "./link.ts";
import type { SessionView } from "./sessionView.ts";
import type { Transcript } from "./voice.ts";

/** The audio an Extension passed to `transcribe` failed; the transcription ends. */
export class AudioFailed extends Data.TaggedError("AudioFailed")<{ readonly cause: unknown }> {}

export interface PolarisClient {
  readonly hosts: ReadonlyArray<HostEntry>;
  connect(hostId: string): Promise<HostInfo>;
  /** Ends when the client closes; breaking out of the loop stops it. */
  subscribeHost(hostId: string): AsyncIterable<HostView>;
  subscribeHosts(): AsyncIterable<ReadonlyArray<HostView>>;
  subscribeSession(
    hostId: string,
    sessionId: string,
    options?: SubscribeSessionOptions
  ): AsyncIterable<SessionView>;
  sendTurn(
    hostId: string,
    sessionId: string,
    prompt: string,
    options?: SendTurnOptions
  ): Promise<void>;
  respondToApproval(
    hostId: string,
    sessionId: string,
    approval: ApprovalRef,
    response: ApprovalResponse
  ): Promise<void>;
  interrupt(hostId: string, sessionId: string, options?: InterruptOptions): Promise<void>;
  continue(hostId: string, sessionId: string): Promise<void>;
  /** Resolves with the new session's id. */
  startSession(hostId: string, input: StartSessionInput): Promise<string>;
  /**
   * Speech to text through the Host: `audio` is 16 kHz signed 16-bit little-endian mono
   * PCM. Snapshots arrive as the provider hears; the last one has `finished`.
   */
  transcribe(hostId: string, audio: AsyncIterable<Uint8Array>): AsyncIterable<Transcript>;
  /** Closes every connection; open feeds end. */
  close(): Promise<void>;
}

/** Wraps an Effect `Polaris` whose connections live in `scope`. */
export const promiseClient = (polaris: Polaris, scope: Scope.Closeable): PolarisClient => ({
  hosts: polaris.hosts,
  connect: (hostId) => Effect.runPromise(polaris.connect(hostId)),
  subscribeHost: (hostId) => Stream.toAsyncIterable(polaris.subscribeHost(hostId)),
  subscribeHosts: () => Stream.toAsyncIterable(polaris.subscribeHosts()),
  subscribeSession: (hostId, sessionId, options) =>
    Stream.toAsyncIterable(polaris.subscribeSession(hostId, sessionId, options)),
  sendTurn: (hostId, sessionId, prompt, options) =>
    Effect.runPromise(polaris.sendTurn(hostId, sessionId, prompt, options)),
  respondToApproval: (hostId, sessionId, approval, response) =>
    Effect.runPromise(polaris.respondToApproval(hostId, sessionId, approval, response)),
  interrupt: (hostId, sessionId, options) =>
    Effect.runPromise(polaris.interrupt(hostId, sessionId, options)),
  continue: (hostId, sessionId) => Effect.runPromise(polaris.continue(hostId, sessionId)),
  startSession: (hostId, input) => Effect.runPromise(polaris.startSession(hostId, input)),
  transcribe: (hostId, audio) =>
    Stream.toAsyncIterable(
      polaris.transcribe(
        hostId,
        Stream.fromAsyncIterable(audio, (cause) => new AudioFailed({ cause }))
      )
    ),
  close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
});

/** `createPolaris` with a transport of your own. Rejects with `InvalidPairing`. */
export const createPolarisWith = async (
  options: PolarisOptions,
  openTransport: OpenTransport
): Promise<PolarisClient> => {
  const scope = Effect.runSync(Scope.make());

  const polaris = await Effect.runPromise(
    Scope.provide(openPolaris(options, openTransport), scope)
  );

  return promiseClient(polaris, scope);
};
