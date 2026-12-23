/**
 * Turns sent from the composer that the thread doesn't show yet (MX-AV): one sent while the Host
 * is away waits, queued, and goes once it is back; one that fails stays with why, to send again.
 * Each send's lifecycle is `sendMachine`, its snapshot kept in a keyed store by the send's id.
 */
import type { Attachment, Command, CommandId } from "@polaris/protocol";
import { createMachineStore } from "@polaris/view-state";
import { Match, Predicate } from "effect";
import { type SendEvent, sendMachine, type SendSnapshot } from "./sendMachine.ts";
import { newCommandId } from "./source.ts";

export type SendStatus =
  /** Sent while the Host was away: it goes once the Host is back. */
  | "queued"
  /** On its way to the Host. */
  | "sending"
  /** The Host took it; waiting for its Turn to show in the thread. */
  | "sent"
  | "failed";

export interface OutgoingSend {
  readonly id: string;
  readonly text: string;
  readonly attachments: ReadonlyArray<Attachment>;
  readonly command: Command;
  /** The session's Turn count when it was sent: its Turn is the one past it. */
  readonly baseline: number;
  readonly status: SendStatus;
  /** Why it failed, as the user reads it. */
  readonly error: string | null;
}

interface SendRecord {
  readonly id: string;
  readonly text: string;
  readonly attachments: ReadonlyArray<Attachment>;
  readonly command: Command;
}

/** How a send shows in the thread; null once its Turn shows there instead (or before it went). */
export const sendStatusOf = (snapshot: SendSnapshot): SendStatus | null =>
  Match.value(snapshot.value).pipe(
    Match.when("queued", (): SendStatus | null => (snapshot.context.shown ? null : "queued")),
    Match.when("sending", (): SendStatus | null => (snapshot.context.shown ? null : "sending")),
    Match.when("sent", (): SendStatus => "sent"),
    Match.whenOr("refused", "lost", (): SendStatus => "failed"),
    Match.whenOr("draft", "landed", () => null),
    Match.exhaustive
  );

/** Still on its way, its Turn shown or not: the next message waits for it, as a follow-up. */
export const isPending = (snapshot: SendSnapshot) =>
  snapshot.value === "queued" || snapshot.value === "sending" || snapshot.value === "sent";

/** A Turn as the outbox reads it: its place in the session and its prompt. */
export interface ShownTurn {
  readonly index: number;
  readonly prompt: string;
}

const promptOf = (record: SendRecord) =>
  Predicate.isTagged(record.command, "SendTurn") ? record.command.prompt : record.text;

let counter = 0;

/** One thread's sends, oldest first, against the Turns the thread shows. */
export const openOutbox = (newId: () => CommandId = newCommandId) => {
  const machines = createMachineStore(sendMachine);
  let records: ReadonlyArray<SendRecord> = [];
  let shown: ReadonlyArray<ShownTurn> = [];
  let turnCount = 0;

  /** Steps one send; true only when its state or context changed. */
  const moveOne = (id: string, event: SendEvent) => {
    const before = machines.get(id);

    if (!machines.send(id, event)) return false;
    const after = machines.get(id);

    if (after.value === before.value && after.context === before.context) return false;

    if (after.value === "landed") {
      records = records.filter((record) => record.id !== id);
      machines.forget(id);
    }

    return true;
  };

  /** Each send against the Turns past its baseline; two sends of one prompt need a Turn each. */
  const settle = () => {
    const used = new Set<number>();

    for (const record of records) {
      const snapshot = machines.get(record.id);
      const baseline = snapshot.context.baseline;

      // The Host never applied a refused send: no Turn is its own.
      if (snapshot.value === "refused") continue;

      const own = shown.find(
        (turn) =>
          turn.index >= baseline && !used.has(turn.index) && turn.prompt === promptOf(record)
      );

      if (own !== undefined) used.add(own.index);
      moveOne(record.id, { type: "turns", count: turnCount, own: own !== undefined });
    }
  };

  /** Steps one send, then settles; false when it didn't move. */
  const step = (id: string, event: SendEvent) => {
    const moved = moveOne(id, event);
    settle();

    return moved;
  };

  const put = (fields: Omit<SendRecord, "id">, ...events: ReadonlyArray<SendEvent>): SendRecord => {
    counter += 1;
    const record = { ...fields, text: fields.text.trim(), id: `send-${counter}` };
    records = [...records, record];

    for (const event of events) step(record.id, event);

    return record;
  };

  const add = (fields: Omit<SendRecord, "id">, away: boolean): SendRecord =>
    put(fields, { type: "send", baseline: turnCount, away, commandId: newId() });

  /** A new session's first Turn, sent before this thread opened and its answer lost (`Handoff`). */
  const addLost = (
    fields: Omit<SendRecord, "id">,
    sent: { readonly commandId: CommandId; readonly error: string }
  ): SendRecord =>
    put(
      fields,
      { type: "send", baseline: 0, away: false, commandId: sent.commandId },
      { type: "lost", error: sent.error }
    );

  /** The session's Turn count and the Turns the thread holds changed. */
  const turns = (count: number, held: ReadonlyArray<ShownTurn>) => {
    turnCount = count;
    shown = held;
    settle();
  };

  /** The Host's connection changed; false when no send moved. */
  const connection = (live: boolean) =>
    records
      .map((record) => step(record.id, { type: live ? "back" : "away" }))
      .some((moved) => moved);

  /** Sends `id` again last, after anything that went meanwhile; null when it can't go again. */
  const again = (id: string, away: boolean) => {
    const record = records.find((held) => held.id === id);

    if (
      record === undefined ||
      !moveOne(id, { type: "again", turnCount, away, commandId: newId() })
    )
      return null;
    records = [...records.filter((held) => held !== record), record];
    settle();

    return record;
  };

  const view = (): ReadonlyArray<OutgoingSend> =>
    records.flatMap((record) => {
      const snapshot = machines.get(record.id);
      const status = sendStatusOf(snapshot);

      return status === null
        ? []
        : [
            {
              ...record,
              status,
              baseline: snapshot.context.baseline,
              error: snapshot.context.error,
            },
          ];
    });

  const pending = () => records.some((record) => isPending(machines.get(record.id)));

  const baselineOf = (id: string) => machines.get(id).context.baseline;

  /** The id its next dispatch goes under: a send the Host may hold keeps the one it went under. */
  const commandIdOf = (id: string) => machines.get(id).context.commandId;

  return { add, addLost, step, turns, connection, again, view, pending, baselineOf, commandIdOf };
};

export type Outbox = ReturnType<typeof openOutbox>;
