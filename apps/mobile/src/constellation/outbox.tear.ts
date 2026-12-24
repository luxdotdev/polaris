import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import type { CommandId } from "@polaris/protocol";
import {
  createVerdictOutbox,
  deliveryKey,
  type VerdictOutbox,
  type VerdictSteps,
} from "./outbox.ts";
import { type Verdict, type VerdictInput, VerdictRefused } from "./verdict.ts";

type Fault = "ok" | "lost" | "refused";

type ClaimSlot = "a" | "b";

type Act =
  | {
      readonly op: "submit";
      readonly slot: ClaimSlot;
      readonly verdict: Verdict;
      readonly reply: string;
      readonly approveFault: Fault;
      readonly tellFault: Fault;
      readonly listenerResubmit?: boolean;
    }
  | {
      readonly op: "retryLost";
      readonly approveFault: Fault;
      readonly tellFault: Fault;
    }
  | { readonly op: "cancel"; readonly slot: ClaimSlot };

interface ClaimSnap {
  readonly state: "none" | "sending" | "failed" | "delivered";
  readonly approved: boolean;
  readonly verdict: Verdict | null;
  readonly appliedApprovals: number;
  readonly appliedTells: number;
  readonly maxConcurrent: number;
  readonly everDelivered: boolean;
}

interface Snap {
  readonly a: ClaimSnap;
  readonly b: ClaimSnap;
  readonly findUndeliveredKey: string | null;
}

/** One action's reply: the snapshot after its round, and what a retry found to resend. */
interface Outcome {
  readonly after: Snap;
  readonly retry: Retry;
}

interface Retry {
  /** Claims whose delivery was lost (failed, not refused) when `retryLost` ran. */
  readonly lost: ReadonlyArray<ClaimSlot>;
  /** Claims the retry itself sent a step for, not another action of the round. */
  readonly sent: ReadonlyArray<ClaimSlot>;
}

const NO_RETRY: Retry = { lost: [], sent: [] };

const CLAIMS = {
  a: {
    constellationId: "c-1",
    taskId: "T1",
    attemptId: "att-1",
    revision: 2,
    head: "aaaa111",
  },
  b: {
    constellationId: "c-1",
    taskId: "T1",
    attemptId: "att-1",
    revision: 3,
    head: "bbbb222",
  },
} as const;

const SLOTS = ["a", "b"] as const;

const KEYS: Readonly<Record<ClaimSlot, string>> = {
  a: deliveryKey(CLAIMS.a),
  b: deliveryKey(CLAIMS.b),
};

interface ClaimCounters {
  readonly appliedApprovals: Set<CommandId>;
  readonly appliedTells: Set<CommandId>;
  activeCalls: number;
  maxConcurrent: number;
  everDelivered: boolean;
}

const makeCounters = (): ClaimCounters => ({
  appliedApprovals: new Set(),
  appliedTells: new Set(),
  activeCalls: 0,
  maxConcurrent: 0,
  everDelivered: false,
});

interface OutboxHarness {
  readonly outbox: VerdictOutbox;
  readonly refusedIds: Set<CommandId>;
  readonly counters: Readonly<Record<ClaimSlot, ClaimCounters>>;
  steps(approveFault: Fault, tellFault: Fault): VerdictSteps;
}

const slotOf = (input: VerdictInput): ClaimSlot =>
  input.revision === CLAIMS.a.revision ? "a" : "b";

const applyStep = async (
  applied: Set<CommandId>,
  refusedIds: Set<CommandId>,
  counters: ClaimCounters,
  commandId: CommandId,
  fault: Fault
): Promise<void> => {
  counters.activeCalls += 1;
  counters.maxConcurrent = Math.max(counters.maxConcurrent, counters.activeCalls);

  try {
    await Promise.resolve();

    if (refusedIds.has(commandId)) throw new VerdictRefused([]);

    if (applied.has(commandId)) {
      if (fault === "lost") throw new Error("The connection dropped");

      return;
    }

    if (fault === "refused") {
      refusedIds.add(commandId);
      throw new VerdictRefused([]);
    }

    applied.add(commandId);

    if (fault === "lost") throw new Error("The connection dropped");
  } finally {
    counters.activeCalls -= 1;
  }
};

const makeHarness = (): OutboxHarness => {
  const outbox = createVerdictOutbox();
  const refusedIds = new Set<CommandId>();
  const counters = { a: makeCounters(), b: makeCounters() };

  outbox.subscribe(() => {
    for (const slot of SLOTS) {
      const claim = CLAIMS[slot];
      const current = outbox.find(claim.constellationId, claim.taskId, claim);

      if (current?.state === "delivered") counters[slot].everDelivered = true;
    }
  });

  return {
    outbox,
    refusedIds,
    counters,
    steps: (approveFault, tellFault) => ({
      approve: (input, commandId) => {
        const c = counters[slotOf(input)];

        return applyStep(c.appliedApprovals, refusedIds, c, commandId, approveFault);
      },
      tell: (input, commandId) => {
        const c = counters[slotOf(input)];

        return applyStep(c.appliedTells, refusedIds, c, commandId, tellFault);
      },
    }),
  };
};

const inputFor = (slot: ClaimSlot, verdict: Verdict, reply: string): VerdictInput => ({
  ...CLAIMS[slot],
  verdict,
  reply,
});

const observeSlot = (h: OutboxHarness, slot: ClaimSlot): ClaimSnap => {
  const claim = CLAIMS[slot];
  const current = h.outbox.find(claim.constellationId, claim.taskId, claim);
  const c = h.counters[slot];

  return {
    state: current?.state ?? "none",
    approved: current?.approved ?? false,
    verdict: current?.input.verdict ?? null,
    appliedApprovals: c.appliedApprovals.size,
    appliedTells: c.appliedTells.size,
    maxConcurrent: c.maxConcurrent,
    everDelivered: c.everDelivered,
  };
};

const observeHarness = (h: OutboxHarness): Snap => {
  const undelivered = h.outbox.find(CLAIMS.a.constellationId, CLAIMS.a.taskId, null);

  return {
    a: observeSlot(h, "a"),
    b: observeSlot(h, "b"),
    findUndeliveredKey: undelivered?.key ?? null,
  };
};

const runSubmit = async (h: OutboxHarness, a: Extract<Act, { readonly op: "submit" }>) => {
  const input = inputFor(a.slot, a.verdict, a.reply);
  const extra: Array<Promise<unknown>> = [];
  let unsubscribe: (() => void) | null = null;

  if (a.listenerResubmit === true) {
    let fired = false;
    unsubscribe = h.outbox.subscribe(() => {
      if (fired) return;
      fired = true;
      extra.push(h.outbox.submit(h.steps(a.approveFault, a.tellFault), input));
    });
  }

  try {
    const first = h.outbox.submit(h.steps(a.approveFault, a.tellFault), input);
    await Promise.all([first, ...extra]);
  } finally {
    unsubscribe?.();
  }
};

const isLost = (h: OutboxHarness, slot: ClaimSlot) => {
  const claim = CLAIMS[slot];
  const d = h.outbox.find(claim.constellationId, claim.taskId, claim);

  return d?.state === "failed" && d.failure?.refused !== true;
};

const sendingNone = (h: OutboxHarness) =>
  SLOTS.every((slot) => observeSlot(h, slot).state !== "sending");

/** Resolves once no claim's delivery is sending; never resubmits, so a dead retry stays dead. */
const deliveriesSettled = (h: OutboxHarness) =>
  new Promise<void>((resolve) => {
    if (sendingNone(h)) {
      resolve();

      return;
    }

    const unsubscribe = h.outbox.subscribe(() => {
      if (!sendingNone(h)) return;
      unsubscribe();
      resolve();
    });
  });

const runRetryLost = async (h: OutboxHarness, approveFault: Fault, tellFault: Fault) => {
  const lost = SLOTS.filter((slot) => isLost(h, slot));
  const sent = new Set<ClaimSlot>();
  const steps = h.steps(approveFault, tellFault);

  const noting =
    (step: VerdictSteps["approve"]): VerdictSteps["approve"] =>
    (input, id) => {
      sent.add(slotOf(input));

      return step(input, id);
    };

  h.outbox.retryLost(
    { approve: noting(steps.approve), tell: noting(steps.tell) },
    CLAIMS.a.constellationId
  );
  await deliveriesSettled(h);

  return { lost, sent: [...sent] };
};

const runAction = async (h: OutboxHarness, a: Act): Promise<Retry> => {
  if (a.op === "submit") {
    await runSubmit(h, a);

    return NO_RETRY;
  }

  if (a.op === "retryLost") return runRetryLost(h, a.approveFault, a.tellFault);

  h.outbox.cancel(KEYS[a.slot]);

  return NO_RETRY;
};

const flush = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

const outboxHost = host<OutboxHarness, Act, Outcome, Snap>({
  open: () => makeHarness(),
  act: async (h, a) => {
    const retry = await runAction(h, a);

    await flush();

    return { after: observeHarness(h), retry };
  },
  round: async (h, actions) => {
    const retries = await Promise.all(actions.map((a) => runAction(h, a)));

    await flush();
    const after = observeHarness(h);

    return retries.map((retry) => ({ after, retry }));
  },
  observe: (h) => observeHarness(h),
});

const undelivered = (s: ClaimSnap) => s.state === "sending" || s.state === "failed";

const checkSlot = (slot: ClaimSlot, s: ClaimSnap) => {
  assert(s.maxConcurrent <= 1, "one-delivery-at-a-time", `claim ${slot}: ${s.maxConcurrent}`);

  assert(
    s.appliedApprovals <= 1,
    "approve-at-most-once",
    `claim ${slot} applied ${s.appliedApprovals} approvals`
  );
  assert(
    s.appliedTells <= 1,
    "message-at-most-once",
    `claim ${slot} applied ${s.appliedTells} messages`
  );

  if (s.everDelivered) expect(s.state, "delivered-is-terminal").toEqual("delivered");

  if (s.appliedApprovals > 0 && s.appliedTells === 0)
    assert(undelivered(s), "approval-never-without-message", `${slot}: ${JSON.stringify(s)}`);

  if (s.state === "delivered") {
    expect(s.appliedTells, "delivered-told-lead").toEqual(1);

    if (s.verdict === "accept") expect(s.appliedApprovals, "delivered-accept-approved").toEqual(1);
  }
};

/** The row that moved on finds an undelivered claim of its task, and only an undelivered one. */
const checkFindUndelivered = (snap: Snap) => {
  const open = SLOTS.flatMap((slot) => (undelivered(snap[slot]) ? [KEYS[slot]] : []));

  if (open.length === 0) expect(snap.findUndeliveredKey, "find-undelivered-none").toEqual(null);
  else
    assert(
      snap.findUndeliveredKey !== null && open.includes(snap.findUndeliveredKey),
      "find-undelivered-names-an-undelivered-claim",
      `found ${String(snap.findUndeliveredKey)}; undelivered ${open.join(", ")}`
    );
};

/** A retry resends every lost delivery, and delivers it when the Host answers. */
const checkRetry = (a: Extract<Act, { readonly op: "retryLost" }>, r: Outcome) => {
  for (const slot of r.retry.lost) {
    assert(
      r.retry.sent.includes(slot),
      "retry-lost-resends",
      `claim ${slot} was lost and the retry made no call`
    );

    if (a.approveFault === "ok" && a.tellFault === "ok")
      expect(r.after[slot].state, "retry-lost-delivers").toEqual("delivered");
  }
};

export default test<Act, undefined, { outbox: typeof outboxHost }>({
  id: "verdict-outbox",
  maxSteps: 14,
  concurrency: 3,
  hosts: { outbox: outboxHost },
  choices(): Choice<Act>[] {
    return [
      choice<Act>(
        {
          op: "submit",
          slot: "a",
          verdict: "accept",
          reply: "Ship it",
          approveFault: "ok",
          tellFault: "ok",
        },
        2
      ),
      choice<Act>(
        {
          op: "submit",
          slot: "a",
          verdict: "accept",
          reply: "Ship it",
          approveFault: "lost",
          tellFault: "ok",
        },
        2
      ),
      choice<Act>(
        {
          op: "submit",
          slot: "a",
          verdict: "accept",
          reply: "Ship it",
          approveFault: "ok",
          tellFault: "lost",
        },
        2
      ),
      choice<Act>({
        op: "submit",
        slot: "a",
        verdict: "accept",
        reply: "Ship it",
        approveFault: "refused",
        tellFault: "ok",
      }),
      choice<Act>({
        op: "submit",
        slot: "a",
        verdict: "accept",
        reply: "Edited",
        approveFault: "ok",
        tellFault: "refused",
      }),
      choice<Act>({
        op: "submit",
        slot: "a",
        verdict: "accept",
        reply: "Ship it",
        approveFault: "ok",
        tellFault: "ok",
        listenerResubmit: true,
      }),
      choice<Act>({
        op: "submit",
        slot: "a",
        verdict: "send-back",
        reply: "Fix tests",
        approveFault: "ok",
        tellFault: "ok",
      }),
      choice<Act>({
        op: "submit",
        slot: "a",
        verdict: "send-back",
        reply: "Fix tests",
        approveFault: "ok",
        tellFault: "lost",
      }),
      choice<Act>({
        op: "submit",
        slot: "a",
        verdict: "send-back",
        reply: "Fix tests",
        approveFault: "ok",
        tellFault: "refused",
      }),
      choice<Act>({
        op: "submit",
        slot: "b",
        verdict: "accept",
        reply: "New claim",
        approveFault: "ok",
        tellFault: "ok",
      }),
      choice<Act>({
        op: "submit",
        slot: "b",
        verdict: "accept",
        reply: "New claim",
        approveFault: "ok",
        tellFault: "lost",
      }),
      choice<Act>({ op: "retryLost", approveFault: "ok", tellFault: "ok" }, 2),
      choice<Act>({ op: "retryLost", approveFault: "lost", tellFault: "lost" }),
      choice<Act>({ op: "cancel", slot: "a" }, 2),
      choice<Act>({ op: "cancel", slot: "b" }),
    ];
  },
  act(w, a) {
    w.hosts.outbox.send(a);
  },
  reply(_w, sent, raw) {
    // SAFETY: outboxHost answers every action with an Outcome.
    const r = raw as Outcome;

    if (sent.action.op === "retryLost") checkRetry(sent.action, r);
  },
  check(w) {
    const s = w.snapshots.outbox;

    checkSlot("a", s.a);
    checkSlot("b", s.b);
    checkFindUndelivered(s);
  },
});
