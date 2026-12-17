/**
 * `packages/client/src/relay/socket.ts` sends `encodeDataFrame(...)` (typed `Uint8Array`)
 * over `WebSocket.send`; TS 7 DOM lib narrows `BufferSource` to `Uint8Array<ArrayBuffer>`.
 */
interface WebSocket {
  send(data: Uint8Array<ArrayBufferLike>): void;
}
