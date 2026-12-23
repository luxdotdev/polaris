import { expect } from "bun:test";
import assert from "node:assert/strict";
import { LanguageDocumentNotification } from "@polaris/protocol";
import { LspFramer } from "../transport/index.ts";
import {
  providerReady,
  runtimeTest as test,
  settlementFixture as fixture,
} from "./cleanup.testing.ts";

for (const operation of ["restart", "configure", "disconnect"] as const) {
  test(`held provider delivery cannot acknowledge a retired context after ${operation}`, async () => {
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();

    const f = await fixture("ordinary", 10, undefined, undefined, (port) => ({
      ...port,
      write: async (bytes) => {
        await port.write(bytes);

        for (const message of new LspFramer().push(bytes)) {
          if (!("method" in message) || message.method !== "textDocument/didChange") continue;
          entered.resolve();
          await gate.promise;
        }
      },
    }));

    try {
      const { context } = await f.acquire();
      await f.open("one", context);
      await providerReady(f, "one", context);

      const pending = f.broker.sync("one", {
        context,
        sequence: 2,
        notification: LanguageDocumentNotification.cases.Change.make({
          uri: f.uri,
          previousVersion: 1,
          version: 2,
          changes: [{ text: "changed" }],
        }),
      });

      await Promise.race([
        entered.promise,
        pending.then(() => {
          throw new Error("Change acknowledged before delivery reached the provider");
        }),
      ]);

      switch (operation) {
        case "restart":
          await f.broker.restart("one", context);
          break;
        case "configure":
          await f.broker.configure("one", context, f.settings);
          break;
        case "disconnect":
          f.broker.disconnect("one");
          break;
      }

      gate.resolve();
      await assert.rejects(pending, { reason: "stale-generation" });
      expect(() => f.broker.snapshot("one", context)).toThrow();
    } finally {
      gate.resolve();
      await f.dispose();
    }

    expect(f.broker.stats().processes).toBe(0);
    expect(f.broker.stats().processSlots).toBe(0);
  });
}
