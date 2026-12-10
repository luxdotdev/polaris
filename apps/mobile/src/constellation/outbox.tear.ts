import { assert, choice, expect, host, knownBug, test, type Choice } from "@anomaly/tear/mbt";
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

const CLAIMS = {
  a: {
    constellationId: "c-1",
    taskId: "M4",
    attemptId: "att-1",
    revision: 2,
    head: "4ace03a",
  },
  b: {
    constellationId: "c-1",
    taskId: "M4",
    attemptId: "att-1",
    revision: 3,
    head: "858d33b",
  },
} as const;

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
    for (const slot of ["a", "b"] as const) {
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

const runRetryLost = async (h: OutboxHarness, approveFault: Fault, tellFault: Fault) => {
  const steps = h.steps(approveFault, tellFault);
  h.outbox.retryLost(steps, CLAIMS.a.constellationId);
  const pending: Array<Promise<unknown>> = [];

  for (const slot of ["a", "b"] as const) {
    const claim = CLAIMS[slot];
    const d = h.outbox.find(claim.constellationId, claim.taskId, claim);

    if (d?.state === "sending") pending.push(h.outbox.submit(steps, d.input));
  }

  await Promise.all(pending);
};

const runAction = async (h: OutboxHarness, a: Act): Promise<void> => {
  if (a.op === "submit") return runSubmit(h, a);

  if (a.op === "retryLost") return runRetryLost(h, a.approveFault, a.tellFault);

  h.outbox.cancel(KEYS[a.slot]);
};

const outboxHost = host<OutboxHarness, Act, Snap, Snap>({
  open: () => makeHarness(),
  act: async (h, a) => {
    await runAction(h, a);

    return observeHarness(h);
  },
  round: async (h, actions) => {
    await Promise.all(actions.map((a) => runAction(h, a)));
    const snap = observeHarness(h);

    return actions.map(() => snap);
  },
  observe: (h) => observeHarness(h),
});

const checkSlot = (slot: ClaimSlot, s: ClaimSnap, findUndeliveredKey: string | null) => {
  // Known bug: outbox.ts:149,173-175 notifies listeners before inflight.set, so a re-entrant submit starts a second delivery.
  if (s.maxConcurrent > 1) knownBug("reentrant-listener-double-delivery", { issue: "ENG-1441" });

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
    assert(
      s.state !== "none" && s.state !== "delivered" && findUndeliveredKey !== null,
      "approval-never-without-message",
      `${slot}: ${JSON.stringify(s)}`
    );

  if (s.state === "delivered") {
    expect(s.appliedTells, "delivered-told-lead").toEqual(1);

    if (s.verdict === "accept") expect(s.appliedApprovals, "delivered-accept-approved").toEqual(1);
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
  check(w) {
    const s = w.snapshots.outbox;

    checkSlot("a", s.a, s.findUndeliveredKey);
    checkSlot("b", s.b, s.findUndeliveredKey);
  },
});
