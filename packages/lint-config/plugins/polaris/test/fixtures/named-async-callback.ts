import { Effect, Stream } from "effect";

declare const emitter: {
  on: (event: string, listener: () => void) => void;
  once: (event: string, listener: () => void) => void;
  addEventListener: (event: string, listener: () => void) => void;
};
declare const promise: Promise<number>;
declare const maybePromise: Promise<number> | undefined;
declare const handler: { onTick: () => void };

export function reported() {
  setTimeout(() => {}, 10);
  setTimeout(function () {}, 10);
  globalThis.setTimeout(async () => {}, 10);
  setInterval(() => {}, 10);
  setImmediate(() => {});
  queueMicrotask(async function () {});
  setTimeout((() => {}) as () => void, 10);

  void new Promise<void>((resolve) => resolve());
  void new Promise(function (resolve) {
    resolve(1);
  });
  void new globalThis.Promise((resolve) => resolve(1));

  void promise.then((value) => value + 1);
  void promise.then(
    function onFulfilled(value) {
      return value;
    },
    () => 0
  );
  void promise.then(null, function () {
    return 0;
  });
  void promise.catch(() => 0);
  void promise.finally(() => {});
  void maybePromise?.then(() => {});

  emitter.addEventListener("close", () => {});
  addEventListener("message", function () {});
  emitter.on("data", () => {});
  emitter.once("end", async () => {});
}

export function allowed() {
  const onTick = () => {};
  const onReject = () => 0;
  const onFinally = () => {};
  const onEvent = () => {};
  const executor = (resolve: (value: number) => void) => resolve(1);

  setTimeout(onTick, 10);
  setTimeout(function onTimeout() {}, 10);
  globalThis.setTimeout(handler.onTick, 10);
  setInterval(async function onInterval() {}, 10);
  setImmediate(onTick);
  queueMicrotask(function onMicrotask() {});
  setTimeout("noop", 10);

  void new Promise(executor);
  void new Promise<number>(function runExecutor(resolve) {
    resolve(1);
  });

  void promise.then(onTick, onReject);
  void promise.then(
    function onFulfilled(value) {
      return value;
    },
    function onRejected() {
      return 0;
    }
  );
  void promise.catch(onReject);
  void promise.catch(function onCaught() {
    return 0;
  });
  void promise.finally(onFinally);
  void promise.finally(function onSettled() {});

  emitter.addEventListener("close", onEvent);
  emitter.addEventListener("close", function onClose() {});
  addEventListener("message", onEvent);
  emitter.on("data", onEvent);
  emitter.on("data", function onData() {});
  emitter.once("end", onEvent);
  emitter.once("end", function onEnd() {});

  void Effect.catch(() => Effect.void);
  void Stream.catch(() => Stream.empty);
}
