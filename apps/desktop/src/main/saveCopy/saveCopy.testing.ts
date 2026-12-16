import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostId } from "@polaris/protocol";
import { Effect, Fiber, ManagedRuntime, Stream } from "effect";
import type { SaveCopyEvent, SaveCopyInput } from "../../shared/saveCopyContract.ts";
import { SaveCopies } from "./index.ts";
import type { Source } from "./source.ts";

export const input: SaveCopyInput = {
  hostId: HostId.make("studio"),
  path: "/src/a",
  kind: "file",
  suggestedName: "a",
};

export const fixture = async () => {
  const root = mkdtempSync(join(tmpdir(), "copy-"));
  const destination = join(root, "chosen");
  const runtime = ManagedRuntime.make(SaveCopies.layer);
  const copies = await runtime.runPromise(SaveCopies);
  const events: SaveCopyEvent[] = [];
  const terminal = Promise.withResolvers<SaveCopyEvent>();

  const reader = Effect.runFork(
    Stream.runForEach(copies.events, (event) =>
      Effect.sync(() => {
        events.push(event);

        if (event.state !== "saving") terminal.resolve(event);
      })
    )
  );

  return {
    root,
    destination,
    events,
    done: terminal.promise,
    start: (source: Partial<Source>, kind: SaveCopyInput["kind"] = "file") =>
      Effect.runPromise(
        copies.start({
          input: { ...input, kind },
          hostLabel: "Studio",
          destination,
          connect: Effect.succeed({
            read: () => Effect.die("unexpected read"),
            take: () => Effect.die("unexpected blob"),
            archive: () => Stream.die("unexpected archive"),
            ...source,
          }),
        })
      ),
    cancel: (id: string) => Effect.runPromise(copies.cancel(id)),
    async close() {
      await runtime.dispose();
      await Effect.runPromise(Fiber.interrupt(reader));
      rmSync(root, { recursive: true, force: true });
    },
  };
};
