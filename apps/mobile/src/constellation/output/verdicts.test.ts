import { expect, test } from "bun:test";
import type { DaemonClient } from "@polaris/client/rpc";
import { ReviewAction } from "@polaris/protocol";
import { Effect } from "effect";
import type { HostConnection } from "../../runtime/hostConnection.ts";
import type { TaskRow } from "../model.ts";
import { createVerdictOutbox, hostSteps, type VerdictSteps } from "../outbox.ts";
import { verdictsOf } from "../useVerdicts.ts";
import { outputView, verdictShown } from "./model.ts";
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

test("an approved Accept whose message to the lead failed stays on its own row, with retry bound to that claim", async () => {
  const outbox = createVerdictOutbox();
  const told: Array<string> = [];
  let tells = 0;

  const steps: VerdictSteps = {
    approve: () => Promise.resolve(),
    tell: (input) => {
      told.push(input.attemptId);
      tells += 1;

      return tells === 1 ? Promise.reject(new Error("no answer")) : Promise.resolve();
    },
  };

  const pane = paneVerdictsOf(
    verdictsOf(outbox, steps, "paper"),
    (r) => r.id,
    new Map(),
    () => undefined
  );

  const lead = { role: "lead", sessionId: "lead", taskId: null } as const;

  await new Promise<void>((resolve) => {
    outbox.subscribe(
      () => outbox.find("paper", "B3", rowOf("B3").handed)?.state === "failed" && resolve()
    );
    pane(rowOf("B3")).send("accept", "Ship it");
  });

  // The Host recorded the approval: B3 is no longer handed, and Needs you moves to C3.
  const after = outputView(
    paperConstellation(NOW, false, false, { approved: ["B3-a2"] }),
    lead,
    null,
    NOW
  );

  const b3 = after.rows.find((r) => r.kind === "task" && r.id === "B3");

  if (b3?.kind !== "task") throw new Error("no row B3");
  const delivery = pane(b3).delivery;

  expect(b3.handed).toBeNull();
  expect(after.initial).toBe("C3");
  expect(delivery).toMatchObject({ state: "failed", approved: true });
  expect(verdictShown(b3, false, delivery)).toBe(true);

  // The failed run settles before the user can tap Retry.
  await new Promise((resolve) => setTimeout(resolve, 0));
  pane(b3).send("accept", "Ship it");
  await new Promise<void>((resolve) => {
    const check = () => outbox.find("paper", "B3", null) === null && resolve();

    outbox.subscribe(check);
    check();
  });

  expect(told).toEqual(["B3-a2", "B3-a2"]);
});
