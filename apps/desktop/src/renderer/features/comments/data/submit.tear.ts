/**
 * Submit review's popover (01-7) under interleavings, over the real `submit.ts`: open, close,
 * choose, Submit and Discard in any order around a request in flight, answered, refused or thrown.
 */
import "../../../test/dom.testing.ts";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { Result } from "../../../../shared/api.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { commentsStore, setPullComments, setSummary } from "./store.ts";
import { clearSubmitFlows, sendDiscard, sendSubmit, stepSubmit, submitFlowOf } from "./submit.ts";

const KEY = "pull:acme/atlas#7";

const PULL = { repo: { owner: "acme", name: "atlas" }, number: 7 };

const SUMMARY = "Looks right";

type Answer = "ok" | "refused" | "throws";

interface Held {
  readonly kind: "submit" | "discard";
  readonly answer: (answer: Answer) => void;
}

interface App {
  readonly held: Array<Held>;
}

type Act =
  | { readonly op: "open" | "close" | "approve" | "submit" | "discard" }
  | { readonly op: "answer"; readonly answer: Answer };

type Reply = { readonly answered: "submit" | "discard" | null; readonly answer: Answer } | null;

interface Snap {
  readonly held: number;
  readonly phase: string;
  readonly error: string | null;
  readonly summary: string;
}

interface State {
  /** GitHub took a submit: the summary went with it. */
  submitted: boolean;
}

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const holding =
  <A>(app: App, kind: Held["kind"], value: A) =>
  () =>
    new Promise<Result<A>>((resolve, reject) => {
      app.held.push({
        kind,
        answer: (answer) => {
          if (answer === "throws") reject(new Error("the bridge closed"));
          else
            resolve(
              answer === "ok"
                ? { ok: true, value }
                : { ok: false, error: { code: "Unknown", message: "GitHub is offline" } }
            );
        },
      });
    });

const popover = host<App, Act, Reply, Snap>({
  async open() {
    clearSubmitFlows();
    commentsStore.setState({ pulls: {}, sessions: {}, batches: {}, summaries: {} });
    const bridge = installFakeBridge();
    const app: App = { held: [] };

    bridge.refuse("github.pull.detail", { code: "Unavailable", message: "offline" });
    bridge.answer("github.review.submit", holding(app, "submit", { commitOid: "head1", at: null }));
    bridge.answer("github.review.discard", holding(app, "discard", null));
    setPullComments(KEY, {
      pull: PULL,
      pullId: "PR_7",
      commitOid: "head1",
      detail: null,
      settled: true,
    });
    setSummary(KEY, SUMMARY);

    return app;
  },
  async act(app, a) {
    let reply: Reply = null;

    if (a.op === "answer") {
      const held = app.held.shift();

      held?.answer(a.answer);
      reply = { answered: held?.kind ?? null, answer: a.answer };
    } else if (a.op === "submit")
      void sendSubmit(KEY, commentsStore.getState().summaries[KEY] ?? "");
    else if (a.op === "discard") void sendDiscard(KEY);
    else if (a.op === "approve") stepSubmit(KEY, { type: "choose", event: "approve" });
    else stepSubmit(KEY, { type: a.op });

    await flush();

    return reply;
  },
  observe(app) {
    const flow = submitFlowOf(KEY);

    return {
      held: app.held.length,
      phase: flow.value,
      error: flow.context.error,
      summary: commentsStore.getState().summaries[KEY] ?? "",
    };
  },
  async close(app) {
    for (const held of app.held.splice(0)) held.answer("ok");
    await flush();
    standInBridge(null);
    clearSubmitFlows();
    commentsStore.setState({ pulls: {}, sessions: {}, batches: {}, summaries: {} });
  },
});

export default test<Act, State, { popover: typeof popover }>({
  id: "submit-review",
  maxSteps: 14,
  concurrency: 2,
  hosts: { popover },
  state: () => ({ submitted: false }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "open" }, 2),
      choice<Act>({ op: "close" }),
      choice<Act>({ op: "approve" }),
      choice<Act>({ op: "submit" }, 2),
      choice<Act>({ op: "discard" }, 2),
    ];

    if (w.snapshots.popover.held > 0)
      out.push(
        choice<Act>({ op: "answer", answer: "ok" }, 2),
        choice<Act>({ op: "answer", answer: "refused" }, 2),
        choice<Act>({ op: "answer", answer: "throws" }, 2)
      );

    return out;
  },
  act(w, a) {
    w.hosts.popover.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: the host's act answers a Reply.
    const r = raw as Reply;

    if (r?.answered === "submit" && r.answer === "ok") w.state.submitted = true;
  },
  check(w) {
    const s = w.snapshots.popover;
    const busy = s.phase === "submitting" || s.phase === "discarding";

    expect(s.held > 1, "one-request-at-a-time").toEqual(false);
    // Busy exactly while GitHub has the request: a thrown one never leaves it sending.
    expect(busy, "busy-exactly-while-a-request-is-out").toEqual(s.held === 1);
    expect(s.error !== null && s.phase !== "form", "an-error-only-in-the-form").toEqual(false);
    expect(s.summary, "the-summary-goes-only-with-a-taken-submit").toEqual(
      w.state.submitted ? "" : SUMMARY
    );
  },
});
