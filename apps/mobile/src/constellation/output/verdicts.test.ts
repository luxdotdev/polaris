import { expect, test } from "bun:test";
import type { DaemonClient } from "@polaris/client/rpc";
import { ReviewAction } from "@polaris/protocol";
import { Effect } from "effect";
import type { HostConnection } from "../../runtime/hostConnection.ts";
import type { TaskRow } from "../model.ts";
import { createVerdictOutbox, type Delivery, hostSteps, type VerdictSteps } from "../outbox.ts";
import { verdictsOf } from "../useVerdicts.ts";
import { type VerdictInput, VerdictRefused } from "../verdict.ts";
import { claimIdentityOf, outputView, strayOf, verdictShown } from "./model.ts";
import { largeConstellation, paperConstellation } from "./paper.testing.ts";
import { paneVerdictsOf, strayVerdictsOf } from "./verdicts.ts";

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
    hostId: "vega-studio",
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

/** A row's verdicts as the tab reads them: matched against the Task's latest claim in `source`. */
const paneOf =
  (outbox: ReturnType<typeof createVerdictOutbox>, steps: VerdictSteps) =>
  (row: TaskRow, source = paperConstellation(NOW)) =>
    paneVerdictsOf(
      outbox,
      steps,
      "paper",
      (r) => r.id,
      new Map(),
      () => undefined
    )(row, claimIdentityOf(source, row.id));

const paneFor = (outbox: ReturnType<typeof createVerdictOutbox>, connection: HostConnection) =>
  paneOf(outbox, hostSteps(connection));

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

  const pane = paneOf(outbox, steps);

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

/** Steps whose approval the Host refuses `refusals` times, recording each claim it approves. */
const refusingHost = (refusals: number) => {
  const approved: Array<string> = [];
  let left = refusals;

  const steps: VerdictSteps = {
    approve: (input) => {
      if (left > 0) {
        left -= 1;

        return Promise.reject(new VerdictRefused([]));
      }

      approved.push(`${input.attemptId}@${input.head}`);

      return Promise.resolve();
    },
    tell: () => Promise.resolve(),
  };

  return { steps, approved };
};

const settled = (outbox: ReturnType<typeof createVerdictOutbox>, state: Delivery["state"]) =>
  new Promise<void>((resolve) => {
    const check = () => outbox.undelivered("paper").some((d) => d.state === state) && resolve();

    outbox.subscribe(check);
    check();
  });

test("a refused verdict stays visible with Retry on its own claim after a replacement claim is handed", async () => {
  const outbox = createVerdictOutbox();
  const { steps, approved } = refusingHost(1);

  const pane = paneOf(outbox, steps);

  const b3 = rowOf("B3");

  pane(b3).send("accept", "Ship it");
  await settled(outbox, "failed");

  // The lead hands a new claim on B3: its row now carries that claim, with no delivery of its own.
  const handed = b3.handed;

  if (handed === null) throw new Error("B3 isn't handed");

  const replaced: TaskRow = {
    ...b3,
    handed: { ...handed, attemptId: "B3-a3", revision: 3, head: "abcdef0" },
  };

  expect(pane(replaced).delivery).toBeNull();

  const strays = strayOf(
    strayVerdictsOf(outbox, steps, "paper"),
    [{ ...replaced, stateWord: "Claim" }],
    (r) => pane(r).delivery
  );

  expect(strays.map((s) => [s.delivery.input.attemptId, s.delivery.failure?.refused])).toEqual([
    ["B3-a2", true],
  ]);

  // The refused run settles before the user can tap Retry.
  await new Promise((resolve) => setTimeout(resolve, 0));
  strays[0]?.send("accept", "Ship it");
  await new Promise<void>((resolve) => {
    const check = () => outbox.undelivered("paper").length === 0 && resolve();

    outbox.subscribe(check);
    check();
  });

  expect(approved).toEqual([`B3-a2@${handed.head}`]);
});

test("an undelivered verdict stays visible while its group is folded, and only once when it isn't", async () => {
  const outbox = createVerdictOutbox();

  const steps: VerdictSteps = {
    approve: () => Promise.resolve(),
    tell: () => Promise.reject(new VerdictRefused([])),
  };

  const pane = paneOf(outbox, steps);

  const lead = { role: "lead", sessionId: "lead", taskId: null } as const;

  pane(rowOf("B3")).send("accept", "Ship it");
  await settled(outbox, "failed");

  const after = paperConstellation(NOW, false, false, { approved: ["B3-a2"] });
  const folded = outputView(after, lead, null, NOW, new Map([["hosts", false]])).rows;
  const open = outputView(after, lead, null, NOW, new Map([["hosts", true]])).rows;
  const all = strayVerdictsOf(outbox, steps, "paper");
  const deliveryOf = (r: TaskRow) => pane(r).delivery;

  expect(folded.some((r) => r.kind === "task" && r.id === "B3")).toBe(false);
  expect(strayOf(all, folded, deliveryOf).map((s) => s.delivery.input.taskId)).toEqual(["B3"]);
  // Unfolded, B3's own row carries it, so it isn't shown twice.
  expect(strayOf(all, open, deliveryOf)).toEqual([]);
});

test("a refused verdict whose claim was re-claimed stays labelled on its own claim, not under the new one", async () => {
  const outbox = createVerdictOutbox();
  const { steps, approved } = refusingHost(1);
  const pane = paneOf(outbox, steps);
  const lead = { role: "lead", sessionId: "lead", taskId: null } as const;

  pane(rowOf("B3")).send("accept", "Ship it");
  await settled(outbox, "failed");

  // The worker claims again on the same Attempt: the new head clears the hand-off.
  const reclaimed = paperConstellation(NOW, false, false, { reclaimed: { B3: "abcdef0123" } });
  const rows = outputView(reclaimed, lead, null, NOW, new Map([["hosts", true]])).rows;
  const b3 = rows.find((r) => r.kind === "task" && r.id === "B3");

  if (b3?.kind !== "task") throw new Error("no row B3");

  expect(b3.handed).toBeNull();
  expect(pane(b3, reclaimed).delivery).toBeNull();

  const sheets = verdictsOf(outbox, steps, "paper", reclaimed);
  expect(sheets.find(b3)).toBeNull();
  sheets.cancel(b3);

  const strays = strayOf(
    strayVerdictsOf(outbox, steps, "paper"),
    rows,
    (r) => pane(r, reclaimed).delivery
  );

  expect(strays.map((s) => `${s.delivery.input.taskId} · claim ${s.delivery.input.head}`)).toEqual([
    "B3 · claim 4c19e2a",
  ]);

  await new Promise((resolve) => setTimeout(resolve, 0));
  strays[0]?.send("accept", "Ship it");
  await new Promise<void>((resolve) => {
    const check = () => outbox.undelivered("paper").length === 0 && resolve();

    outbox.subscribe(check);
    check();
  });

  expect(approved).toEqual(["B3-a2@4c19e2a"]);
});

test("the claim sheet retains the delivered verdict only while it shows the same claim", async () => {
  const outbox = createVerdictOutbox();
  const { steps } = refusingHost(0);
  const row = rowOf("B3");
  paneOf(outbox, steps)(row).send("accept", "Ship it");
  await delivered(outbox, row);

  const approved = paperConstellation(NOW, false, false, { approved: ["B3-a2"] });
  const reclaimed = paperConstellation(NOW, false, false, { reclaimed: { B3: "abcdef0123" } });
  const after = { ...row, handed: null };
  const sheet = verdictsOf(outbox, steps, "paper", approved);

  expect(sheet.find(after)).toBeNull();
  expect(sheet.find(after, "B3-a2")?.state).toBe("delivered");
  expect(verdictsOf(outbox, steps, "paper", reclaimed).find(after, "B3-a2")).toBeNull();
});

test("a render with one pending verdict among 1,000 delivered reads each delivery a bounded number of times", async () => {
  const tasks = 1000;
  const big = largeConstellation(tasks, NOW);
  const outbox = createVerdictOutbox();
  let reads = 0;

  // Counts every read of a delivery's constellation and Task, as a scan over history would make.
  const counted = (input: VerdictInput): VerdictInput => {
    const { constellationId, taskId, ...rest } = input;

    // SAFETY: both keys taken out of `rest` are put back as getters, so it is a whole VerdictInput.
    return Object.defineProperties(rest, {
      constellationId: { enumerable: true, get: () => ((reads += 1), constellationId) },
      taskId: { enumerable: true, get: () => ((reads += 1), taskId) },
    }) as VerdictInput;
  };

  const input = (taskId: string, attemptId: string): VerdictInput => ({
    verdict: "send-back",
    constellationId: "paper",
    taskId,
    attemptId,
    revision: 1,
    head: "4c19e2a",
    reply: "",
  });

  const ok: VerdictSteps = { approve: () => Promise.resolve(), tell: () => Promise.resolve() };
  const refuse: VerdictSteps = { ...ok, tell: () => Promise.reject(new VerdictRefused([])) };

  await Promise.all(
    Array.from({ length: tasks }, (_, k) =>
      outbox.submit(ok, counted(input(`T${k + 1}`, `T${k + 1}-a1`)))
    )
  );
  await outbox.submit(refuse, counted(input("T1", "T1-a0")));

  const pane = paneOf(outbox, ok);
  const rows = outputView(big, { role: "lead", sessionId: "lead", taskId: null }, null, NOW).rows;

  reads = 0;

  for (const r of rows) if (r.kind === "task") pane(r, big);
  const strays = strayOf(strayVerdictsOf(outbox, ok, "paper"), rows, (r) => pane(r, big).delivery);

  // Linear in rows plus history; a scan per row would be about a million.
  expect(reads).toBeLessThan(2 * (tasks + tasks));
  expect(strays.map((s) => s.delivery.input.attemptId)).toEqual(["T1-a0"]);
});
