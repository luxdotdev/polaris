import { expect, test } from "bun:test";
import { connect } from "node:net";
import { once } from "node:events";
import { Effect } from "effect";
import { postTraces, withTraceFixture } from "./testing.ts";

test("a slow authenticated token cannot occupy another token's slot and has a total deadline", () => {
  const deadline = Promise.withResolvers<{ milliseconds: number; fire: () => void }>();
  const linger = Promise.withResolvers<{ milliseconds: number; fire: () => void }>();

  return withTraceFixture(
    async (f) => {
      const url = new URL(`${f.endpoint}/v1/traces`);
      const socket = connect(f.port, "127.0.0.1");
      const response = Promise.withResolvers<string>();
      let output = "";
      socket.on("data", (data) => {
        output += data.toString();

        if (output.includes("OTLP body deadline exceeded")) response.resolve(output);
      });
      socket.on("error", response.reject);
      // The connect and close observers are also awaited below; handle a response error on early exit.
      void response.promise.catch(() => {});
      const closed = new Promise<boolean>((resolve) => socket.once("close", resolve));

      try {
        await once(socket, "connect");
        socket.write(
          `POST ${url.pathname} HTTP/1.1\r\nHost: 127.0.0.1:${f.port}\r\nContent-Type: application/json\r\nContent-Length: 10000\r\n\r\n `
        );
        const admitted = await deadline.promise;
        expect(admitted.milliseconds).toBe(5000);
        expect((await postTraces(f.endpoint!)).status).toBe(429);
        const other = await Effect.runPromise(f.runtime.terminalEnvironment(f.root, {}));
        expect((await postTraces(other.OTEL_EXPORTER_OTLP_ENDPOINT!)).status).toBe(200);
        expect(output).toBe("");

        admitted.fire();
        expect(await response.promise).toMatch(/^HTTP\/1\.1 408 /);
        // The answer is readable while the receiver is still draining the incomplete body.
        expect(socket.destroyed).toBe(false);
        const draining = await linger.promise;
        expect(draining.milliseconds).toBe(500);
        draining.fire();
        await closed;
        expect((await postTraces(f.endpoint!)).status).toBe(200);
      } finally {
        socket.destroy();
        await closed;
      }
    },
    {
      bodyTimer: (phase, milliseconds, fire) => {
        const timer = phase === "linger" ? linger : deadline;
        timer.resolve({ milliseconds, fire });

        return () => {};
      },
    }
  );
});
