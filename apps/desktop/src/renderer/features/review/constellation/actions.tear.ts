import "../../../test/dom.testing.ts";
import { ConstellationId } from "@polaris/protocol";
import { Predicate } from "effect";
import { choice, expect, host, test, type Choice, type DeepReadonly } from "@anomaly/tear/mbt";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import { standInBridge } from "../../bridge.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { removeFeedback, setFeedbackMessage } from "../../comments/data/actions.ts";
import { batchOf, commentsStore, setBatch } from "../../comments/data/store.ts";
import { addDraft } from "../../comments/model/feedback.ts";
import { attempt, b1Claim } from "../../constellation/preview/graph.ts";
import { installConstellationClient, ipcConstellationClient } from "../../constellation/client.ts";
import { claimReviews } from "../../constellation/ui/claimReview.ts";
import {
  acceptClaim,
  approveClaim,
  sendToWorker,
  steerWorker,
  type WorkerTarget,
} from "./actions.ts";

const SUBJECT = "session:lead:s-b1";

const target: WorkerTarget = {
  leadHostKey: "lead",
  constellationId: ConstellationId.make("c1"),
  attempt: attempt({ taskId: "B1", state: "review", minutes: 40, claim: b1Claim }),
};

/** Send-back, Approve and Accept are reviews of the Attempt; a steer is a message. */
type Route = "sendBack" | "approve" | "accept" | "steer";

type Answer = Result<RequestOutput<"constellation.review">>;

const LANDED: Answer = {
  ok: true,
  value: {
    summary: "",
    next: "",
    revision: 3,
    sequence: null,
    constellation: null,
    projections: [],
    proposals: [],
    leaderless: false,
  },
};

/** The drafts and message a request carried: each is a unique `note-N` or `msg-N` token. */
const tokensOf = (text: string) => text.match(/\b(?:note|msg)-\d+\b/g) ?? [];

interface Pending {
  readonly id: number;
  readonly route: Route;
  readonly tokens: ReadonlyArray<string>;
  readonly resolve: (answer: Answer) => void;
  done: Promise<boolean>;
}

interface WorkerApp {
  next: number;
  inFlight: Pending[];
  landed: Set<string>;
  /** A token sent while it was in flight or after it landed, or a second review at once. */
  violations: string[];
}

type Act =
  | { op: "draft" }
  | { op: "message" }
  | { op: "remove" }
  | { op: "send"; route: Route }
  | { op: "answer"; index: number; ok: boolean };

type Reply =
  | { kind: "drafted"; note: string }
  | { kind: "messaged"; message: string }
  | { kind: "removed"; note: string | null }
  | { kind: "started" }
  | { kind: "answered"; tokens: ReadonlyArray<string>; ok: boolean }
  | { kind: "stale" };

interface Snap {
  notes: ReadonlyArray<string>;
  message: string;
  inFlight: number;
  violations: ReadonlyArray<string>;
}

const resetStores = () => {
  commentsStore.setState({ batches: {} });
  claimReviews.clear();
};

/** Holds every request until the model answers it, and records what each one carried. */
const holdRequests = (app: WorkerApp, route: Route, text: string) => {
  const tokens = tokensOf(text);
  const carried = new Set(app.inFlight.flatMap((p) => p.tokens));

  for (const token of tokens) {
    if (carried.has(token) || app.landed.has(token)) app.violations.push(`${route}:${token}`);
  }

  // The header, the row and the Claim card share one review store: one review at a time.
  if (route !== "steer" && app.inFlight.some((p) => p.route !== "steer"))
    app.violations.push(`${route}:while-a-review-is-out`);

  return new Promise<Answer>((resolve) => {
    app.inFlight.push({ id: ++app.next, route, tokens, resolve, done: Promise.resolve(false) });
  });
};

const SEEN = { head: b1Claim.head, revision: target.attempt.revision };

const sendBy = (route: Route): Promise<boolean> => {
  if (route === "approve") return approveClaim(target);

  if (route === "accept")
    return acceptClaim(target, SEEN, { leadBranch: null, onApprove: () => undefined });

  return route === "sendBack" ? sendToWorker(target, SUBJECT) : steerWorker(target, SUBJECT);
};

const routeOf = (tag: string): Route => {
  if (tag === "Approve") return "approve";

  return tag === "Accept" ? "accept" : "sendBack";
};

const start = (app: WorkerApp, route: Route): Reply => {
  const before = app.inFlight.length;

  const done = sendBy(route);

  const added = app.inFlight.length > before ? app.inFlight.at(-1) : undefined;

  if (added !== undefined) added.done = done;

  return { kind: "started" };
};

const answer = async (app: WorkerApp, index: number, ok: boolean): Promise<Reply> => {
  const req = app.inFlight[index];

  if (req === undefined) return { kind: "stale" };
  app.inFlight.splice(index, 1);

  if (ok) {
    for (const token of req.tokens) app.landed.add(token);
    req.resolve(LANDED);
  } else {
    req.resolve({ ok: false, error: { code: "NotConnected", message: "lead is offline" } });
  }

  await req.done;

  return { kind: "answered", tokens: req.tokens, ok };
};

const workerHost = host<WorkerApp, Act, Reply, Snap>({
  open() {
    resetStores();
    installConstellationClient(ipcConstellationClient);

    const bridge = installFakeBridge();

    const app: WorkerApp = { next: 0, inFlight: [], landed: new Set(), violations: [] };

    bridge.answer("constellation.review", (input) =>
      holdRequests(
        app,
        routeOf(input.action._tag),
        Predicate.isTagged(input.action, "SendBack") ? input.action.reason : ""
      )
    );
    bridge.answer("constellation.message", (input) => holdRequests(app, "steer", input.text));

    return app;
  },
  async act(app, a) {
    switch (a.op) {
      case "draft": {
        const note = `note-${++app.next}`;
        const lines = { start: 12, end: 12, side: "new" as const };
        const draft = { id: note, path: "src/serve.ts", lines, code: "", note, findingId: null };

        setBatch(SUBJECT, addDraft(batchOf(SUBJECT), draft));

        return { kind: "drafted", note };
      }

      case "message": {
        const message = `msg-${++app.next}`;

        setFeedbackMessage(SUBJECT, message);

        return { kind: "messaged", message };
      }

      case "remove": {
        const draft = batchOf(SUBJECT).comments[0];

        if (draft !== undefined) removeFeedback(SUBJECT, draft.id);

        return { kind: "removed", note: draft?.note ?? null };
      }

      case "send":
        return start(app, a.route);
      case "answer":
        return answer(app, a.index, a.ok);
    }
  },
  observe(app) {
    const batch = batchOf(SUBJECT);

    return {
      notes: batch.comments.map((c) => c.note),
      message: batch.message,
      inFlight: app.inFlight.length,
      violations: app.violations.slice(),
    };
  },
  async close(app) {
    for (const req of app.inFlight.splice(0)) {
      req.resolve({ ok: false, error: { code: "NotConnected", message: "closed" } });
      await req.done;
    }

    standInBridge(null);
    resetStores();
  },
});

interface State {
  /** Drafts written and not yet landed: they stay in the batch. */
  drafts: string[];
  /** The message last written, until a request carrying it lands. */
  message: string;
}

const applyReply = (state: State, r: Reply) => {
  switch (r.kind) {
    case "drafted":
      state.drafts.push(r.note);

      return;
    case "messaged":
      state.message = r.message;

      return;
    case "removed":
      state.drafts = state.drafts.filter((n) => n !== r.note);

      return;
    case "answered": {
      if (!r.ok) return;
      const landed = new Set(r.tokens);

      state.drafts = state.drafts.filter((n) => !landed.has(n));

      if (landed.has(state.message)) state.message = "";

      return;
    }

    default:
      return;
  }
};

const checkBatch = (state: DeepReadonly<State>, snap: Snap) => {
  const present = new Set(snap.notes);

  expect(
    state.drafts.filter((n) => !present.has(n)),
    "unsent-drafts-survive"
  ).toEqual([]);
  expect(snap.message, "unsent-message-survives").toEqual(state.message);
};

export default test<Act, State, { worker: typeof workerHost }>({
  id: "review-worker-actions",
  maxSteps: 12,
  concurrency: 2,
  hosts: { worker: workerHost },
  state: () => ({ drafts: [], message: "" }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.worker;

    const out: Choice<Act>[] = [
      choice<Act>({ op: "draft" }, 3),
      choice<Act>({ op: "message" }, 2),
      choice<Act>({ op: "send", route: "sendBack" }, 2),
      choice<Act>({ op: "send", route: "steer" }, 3),
      choice<Act>({ op: "send", route: "approve" }, 2),
      choice<Act>({ op: "send", route: "accept" }, 2),
    ];

    if (snap.notes.length > 0) out.push(choice<Act>({ op: "remove" }));

    for (let index = 0; index < snap.inFlight; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 3));
      out.push(choice<Act>({ op: "answer", index, ok: false }, 2));
    }

    return out;
  },
  act(w, a) {
    w.hosts.worker.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: the host's Reply union matches every return value of workerHost.act.
    applyReply(w.state, raw as Reply);
  },
  check(w) {
    const snap = w.snapshots.worker;

    checkBatch(w.state, snap);
    expect(snap.violations, "each-draft-goes-once-and-one-review-at-a-time").toEqual([]);
  },
});
