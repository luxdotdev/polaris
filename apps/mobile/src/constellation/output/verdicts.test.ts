import { expect, test } from "bun:test";
import type { DaemonClient } from "@polaris/client/rpc";
import { ReviewAction } from "@polaris/protocol";
import { Effect } from "effect";
import type { HostConnection } from "../../runtime/hostConnection.ts";
import type { TaskRow } from "../model.ts";
import { createVerdictOutbox, hostSteps } from "../outbox.ts";
import { verdictsOf } from "../useVerdicts.ts";
import { outputView } from "./model.ts";
import { paperConstellation } from "./paper.testing.ts";
import { paneVerdictsOf } from "./verdicts.ts";

type ReviewInput = Parameters<DaemonClient["constellation.review"]>[0];

type MessageInput = Parameters<DaemonClient["constellation.message"]>[0];

type Sent =
  | { readonly rpc: "constellation.review"; readonly input: ReviewInput }
  | { readonly rpc: "constellation.message"; readonly input: MessageInput };

/** A Host whose client records each verdict command it is sent and accepts it. */
const fakeHost = () => {
  const sent: Array<Sent> = [];

  // SAFETY: the verdict steps only run these two and ignore what they return.
  const review = ((input: ReviewInput) =>
    Effect.sync(() => {
      sent.push({ rpc: "constellation.review", input });
    })) as DaemonClient["constellation.review"];

  // SAFETY: as above.
  const message = ((input: MessageInput) =>
    Effect.sync(() => {
      sent.push({ rpc: "constellation.message", input });
    })) as DaemonClient["constellation.message"];

  const verdictsOnly = { "constellation.review": review, "constellation.message": message };
  // SAFETY: the verdict steps call no other RPC.
  const client = verdictsOnly as DaemonClient;

  const runOnly: Pick<HostConnection, "hostId" | "run"> = {
    hostId: "mac-studio",
    run: (operation) => Effect.runPromise(operation(client)),
  };

  // SAFETY: hostSteps uses only `run`.
  return { sent, connection: runOnly as HostConnection };
};

const textOf = (s: Sent | undefined) => (s?.rpc === "constellation.message" ? s.input.text : null);

const NOW = Date.parse("2026-12-15T14:00:00Z");

const rowOf = (id: string): TaskRow => {
  const row = outputView(
    paperConstellation(NOW),
    { role: "lead", sessionId: "lead", taskId: null },
    null,
    NOW
  ).rows.find((r) => r.kind === "task" && r.id === id);

  if (row?.kind !== "task") throw new Error(`no row ${id}`);

  return row;
};

const delivered = (outbox: ReturnType<typeof createVerdictOutbox>, row: TaskRow) =>
  new Promise<void>((resolve) => {
    const check = () => {
      if (outbox.find("paper", row.id, row.handed)?.state === "delivered") resolve();
    };

    outbox.subscribe(check);
    check();
  });

const paneFor = (outbox: ReturnType<typeof createVerdictOutbox>, connection: HostConnection) =>
  paneVerdictsOf(
    verdictsOf(outbox, hostSteps(connection), "paper"),
    (r) => r.id,
    new Map(),
    () => undefined
  );

test("Accept on the Output pane's open claim approves that Attempt on the Host, then tells the lead", async () => {
  const { sent, connection } = fakeHost();
  const outbox = createVerdictOutbox();
  const row = rowOf("B3");

  paneFor(outbox, connection)(row).send("accept", "Ship it");
  await delivered(outbox, row);

  expect(sent.map((s) => s.rpc)).toEqual(["constellation.review", "constellation.message"]);
  expect(sent[0]?.input).toMatchObject({
    constellationId: "paper",
    attemptId: "B3-a2",
    revision: 2,
    action: ReviewAction.cases.Approve.make({}),
  });
  expect(textOf(sent[1])).toBe(
    "Accept B3 (claim 4c19e2a). I approved it on my phone; merge it and accept it. My answer: Ship it"
  );
});

test("Send back tells the lead only, with the user's reason", async () => {
  const { sent, connection } = fakeHost();
  const outbox = createVerdictOutbox();
  const row = rowOf("C3");

  paneFor(outbox, connection)(row).send("send-back", "Tint by severity first");
  await delivered(outbox, row);

  expect(sent.map((s) => [s.rpc, textOf(s)])).toEqual([
    ["constellation.message", "Send back C3 (claim 4c19e2a): Tint by severity first"],
  ]);
});
