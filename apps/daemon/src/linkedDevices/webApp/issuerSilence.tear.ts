import { choice, expect, host, test } from "@anomaly/tear/mbt";
import { Redacted } from "effect";
import "../../shares/body.ts";
import { ISSUER_SILENCE_MS, type PollClock, watchIssuer } from "./issuer.ts";

/** `sleep` moves the clock without running a timer, as a suspended Host does. */
type Action = "answer" | "fail" | "wait" | "sleep" | "admit";

const STEP = 6 * 60_000;

const manualClock = () => {
  let now = 1_000_000;
  const timers = new Set<{ readonly at: number; readonly run: () => void }>();

  const clock: PollClock = {
    now: () => now,
    after: (run, ms) => {
      const timer = { at: now + ms, run };
      timers.add(timer);

      return () => void timers.delete(timer);
    },
  };

  /** Runs what is due by `to`, the clock standing at each timer as it runs. */
  const runDue = (to: number) => {
    const [due] = [...timers].filter((timer) => timer.at <= to).sort((a, b) => a.at - b.at);

    if (due === undefined) return false;
    timers.delete(due);
    now = Math.max(now, due.at);
    due.run();

    return true;
  };

  const jump = (ms: number) => void (now += ms);

  return { clock, runDue, jump, now: () => now };
};

const answered = (etag: string | null) =>
  etag === null
    ? Response.json({ browsers: [], passkeys: [] }, { headers: { etag: '"one"' } })
    : new Response(null, { status: 304 });

const fixture = () => {
  const time = manualClock();
  const cancel = new AbortController();
  let pending: { etag: string | null; answer: (response: Response) => void } | null = null;
  let listed = false;
  let answeredAt = time.now();

  const contact = watchIssuer(
    {
      issuer: "https://issuer.test",
      hostId: "host",
      capability: Redacted.make("test"),
      request: (_url, init) => {
        const { promise, resolve } = Promise.withResolvers<Response>();
        pending = { etag: new Headers(init?.headers).get("If-None-Match"), answer: resolve };

        return promise;
      },
    },
    cancel.signal,
    (feed) => {
      answeredAt = time.now();

      if (feed !== null) listed = true;
    },
    () => {},
    () => {
      listed = false;
    },
    time.clock
  );

  const turn = () =>
    new Promise<void>(function settled(resolve) {
      setImmediate(resolve);
    });

  /** Until the poll is out: a second is more than its pace, and less than a step. */
  const polling = async () => {
    while (pending === null) {
      if (!time.runDue(time.now() + 60_000)) await turn();
    }

    return pending;
  };

  const reply = async (response: (etag: string | null) => Response) => {
    const { etag, answer } = await polling();
    pending = null;
    answer(response(etag));
    await polling();
  };

  let admitted: boolean | null = null;

  const step = async (action: Action) => {
    admitted = null;

    if (action === "answer") {
      await reply(answered);

      // "Unchanged" to a request older than the lapse: the Host asks once more, for the list.
      if (!listed) await reply(answered);
    }

    if (action === "fail") await reply(() => new Response(null, { status: 503 }));

    if (action === "sleep") time.jump(STEP);

    if (action === "wait") {
      const until = time.now() + STEP;

      while (time.runDue(until)) continue;
      time.jump(Math.max(0, until - time.now()));
    }

    if (action === "admit") admitted = contact.fresh();
  };

  return {
    step,
    close: () => cancel.abort(),
    seen: () => ({ action: admitted, listed, silence: time.now() - answeredAt }),
  };
};

const contact = host<
  ReturnType<typeof fixture>,
  Action,
  void,
  ReturnType<ReturnType<typeof fixture>["seen"]>
>({
  open: fixture,
  act: (app, action) => app.step(action),
  observe: (app) => app.seen(),
  close: (app) => app.close(),
});

export default test<
  Action,
  { last: Action | null; answered: boolean },
  { contact: typeof contact }
>({
  id: "web-app-issuer-silence",
  maxSteps: 14,
  hosts: { contact },
  state: () => ({ last: null, answered: false }),
  choices: () => (["answer", "fail", "wait", "sleep", "admit"] as const).map((op) => choice(op)),
  act(w, action) {
    w.state.last = action;

    if (action === "answer") w.state.answered = true;
    w.hosts.contact.send(action);
  },
  check(w) {
    const { action, listed, silence } = w.snapshots.contact;
    const silent = silence >= ISSUER_SILENCE_MS;

    if (w.state.last === "admit") {
      expect(action, "admits-only-while-the-issuer-answered-lately").toEqual(!silent);
      expect(listed, "a-refused-browser-is-not-listed").toEqual(w.state.answered && !silent);
    }

    if (w.state.last === "wait" && silent)
      expect(listed, "silence-drops-browsers-without-an-admission").toEqual(false);

    if (w.state.last === "answer") expect(listed, "an-answer-lists-browsers-again").toEqual(true);
  },
});
