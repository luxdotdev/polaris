import type { SessionId } from "@polaris/protocol";
import { Effect, Latch } from "effect";
import type { HarnessDriver, HarnessRestart } from "../harness/HarnessDriver.ts";
import type { CommitResult } from "../store/EventStore.ts";
import type { ServiceError } from "../services.ts";
import type { DecideFor, LiveHarness } from "./runtime.ts";
import { decideSession } from "./session.ts";

type Owner = HarnessRestart["owner"];

/** Loss and positive exit can arrive in either order. Register before the loss transaction yields. */
export const detachedOwners = (
  recordFor: (id: SessionId, decide: DecideFor) => Effect.Effect<CommitResult, ServiceError>
) => {
  const lost = new Map<
    SessionId,
    { driver: HarnessDriver; owner: Owner | undefined; stopped: Latch.Latch }
  >();

  const capture = (id: SessionId, entry: LiveHarness) => {
    const owner = entry.session.restartServer?.()?.owner;
    const exited = entry.session.ownerExit?.();

    if (owner === undefined && exited === undefined) return;
    const ticket = { driver: entry.driver, owner, stopped: Latch.makeUnsafe(false) };
    lost.set(id, ticket);
    const current = () => lost.get(id) === ticket;

    const forget = () => {
      if (current()) lost.delete(id);
    };

    const wait =
      exited === undefined ? ticket.stopped.await : Effect.raceFirst(exited, ticket.stopped.await);

    return {
      forget,
      confirm: wait.pipe(
        Effect.andThen(
          recordFor(id, (record) =>
            current() ? decideSession(record, { type: "child.ownerExited" }).events : []
          )
        ),
        Effect.ensuring(Effect.sync(forget))
      ),
    };
  };

  const confirm = (driver: HarnessDriver, owner: Owner) =>
    Effect.sync(() => {
      for (const ticket of lost.values())
        if (ticket.driver === driver && ticket.owner === owner) ticket.stopped.openUnsafe();
    });

  const attached = (id: SessionId) => {
    const previous = lost.get(id);
    lost.delete(id);
    previous?.stopped.openUnsafe(); // Release the waiter; its transaction now finds a stale ticket.
  };

  return { capture, attached, confirm };
};
