import { expect, test } from "bun:test";
import { transmit } from "./transmit.ts";

test("an interrupted Send aborts its request instead of waiting out the deadline", async () => {
  const reached = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  let sawAbort = false;

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // Bun's default closes an idle connection after 10 s, which would read as the abort.
    idleTimeout: 0,
    fetch: (request) =>
      new Promise<Response>(() => {
        request.signal.addEventListener("abort", () => {
          sawAbort = true;
          aborted.resolve();
        });
        reached.resolve();
      }),
  });

  try {
    const controller = new AbortController();

    const sent = transmit(
      { method: "GET", url: `http://127.0.0.1:${server.port}/`, headers: [] },
      { timeoutMs: 60_000, signal: controller.signal }
    );

    await reached.promise;
    controller.abort();
    const [result] = await Promise.all([sent, aborted.promise]);

    // An abort maps to "failed", whereas waiting out timeoutMs maps to "timeout".
    expect(result.outcome).toBe("failed");
    expect(sawAbort).toBe(true);
  } finally {
    await server.stop(true);
  }
}, 15_000);
