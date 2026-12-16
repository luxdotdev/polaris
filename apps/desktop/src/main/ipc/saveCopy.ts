import { Effect, SubscriptionRef } from "effect";
import type { SaveCopyInput } from "../../shared/saveCopyContract.ts";
import type { DiagnosticsSaver } from "../diagnostics/index.ts";
import { HostDirectory } from "../hosts.ts";
import { SaveCopies, defaultName, snapshotDestination } from "../saveCopy/index.ts";
import { sourceOf } from "../saveCopy/source.ts";

const unavailable = { code: "SaveUnavailable", message: "Could not open the save panel" };

export const saveCopyHandlers = (panel?: Pick<DiagnosticsSaver, "choosePath" | "reveal">) => ({
  "files.saveCopy": Effect.fn("files.saveCopy")(function* (input: SaveCopyInput) {
    if (!panel) return yield* Effect.fail(unavailable);

    const destination = yield* Effect.tryPromise({
      try: async () => {
        const path = await panel.choosePath(defaultName(input));

        return path ? snapshotDestination(path) : null;
      },
      catch: () => unavailable,
    });

    if (!destination) return null;
    const directory = yield* HostDirectory;
    const views = yield* SubscriptionRef.get(directory.views);

    const matches = views.filter((view) => view.status.host?.hostId === input.hostId);
    const host = matches.find((view) => view.status.state === "connected");

    const connect = Effect.gen(function* () {
      if (!host) return yield* Effect.fail("host-offline" as const);

      const session = yield* directory.connection(host.key).pipe(
        Effect.flatMap((connection) => connection.session),
        Effect.mapError(() => "host-offline" as const)
      );

      if (session.host.hostId !== input.hostId) return yield* Effect.fail("host-offline" as const);

      if (!session.capabilities.includes(input.kind === "file" ? "files.read" : "files.archive"))
        return yield* Effect.fail("read-failed" as const);

      return sourceOf(session);
    });

    return yield* SaveCopies.use((copies) =>
      copies.start({
        input,
        destination,
        hostLabel: host?.label ?? matches[0]?.label ?? input.hostId,
        connect,
      })
    );
  }),
  "files.cancelSaveCopy": ({ id }: { id: string }) => SaveCopies.use((copies) => copies.cancel(id)),
  "files.revealSaved": ({ localPath }: { localPath: string }) =>
    SaveCopies.useSync((copies) => {
      if (copies.hasSaved(localPath)) panel?.reveal(localPath);
    }),
});
