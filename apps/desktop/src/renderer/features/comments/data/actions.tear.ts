import "../../../test/dom.testing.ts";
import { Predicate } from "effect";
import {
  choice,
  expect,
  host,
  knownBug,
  test,
  type Choice,
  type DeepReadonly,
} from "@anomaly/tear/mbt";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import { standInBridge } from "../../bridge.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { addToFeedback, type Done, removeFeedback, sendFeedback, sendNow } from "./actions.ts";
import {
  batchOf,
  type ComposerAnchor,
  commentsStore,
  composerOf,
  openComposer,
  setSessionComments,
} from "./store.ts";

const SESSION = "session:s1";

type DispatchResult = Result<RequestOutput<"dispatch">>;

const DISPATCH_OK: DispatchResult = { ok: true, value: { sequence: null } };

const anchorAt = (line: 12 | 20): ComposerAnchor => ({
  path: "src/serve.ts",
  side: "new",
  start: line,
  end: line,
  code: `line_${line}()`,
});

interface DuplicateRecord {
  readonly note: string;
  readonly source: "sendFeedback" | "sendNow";
  readonly composerNote: string | null;
}

interface PendingDispatch {
  readonly id: number;
  readonly source: "sendFeedback" | "sendNow";
  readonly notes: ReadonlyArray<string>;
  readonly resolve: (result: DispatchResult) => void;
  done: Promise<Done>;
}

interface CommentsApp {
  nextNote: number;
  nextDispatchId: number;
  pendingSource: "sendFeedback" | "sendNow" | null;
  inFlight: PendingDispatch[];
  succeededNotes: Set<string>;
  duplicateNotes: DuplicateRecord[];
}

type Act =
  | { op: "open"; line: 12 | 20; withText: boolean }
  | { op: "addToFeedback" }
  | { op: "remove"; index: number }
  | { op: "sendFeedback" }
  | { op: "sendNow" }
  | { op: "answer"; index: number; ok: boolean };

type Reply =
  | { kind: "opened"; line: 12 | 20; text: string; fresh: boolean; wasBusy: boolean }
  | { kind: "added"; ok: boolean; note: string | null }
  | { kind: "removed"; note: string | null }
  | { kind: "startedSendFeedback"; id: number | null; notes: ReadonlyArray<string> }
  | { kind: "startedSendNow"; id: number | null; notes: ReadonlyArray<string> }
  | {
      kind: "answered";
      id: number;
      source: "sendFeedback" | "sendNow";
      notes: ReadonlyArray<string>;
      ok: boolean;
    }
  | { kind: "stale" };

interface Snap {
  batchNotes: ReadonlyArray<string>;
  composer: {
    readonly line: number;
    readonly text: string;
    readonly busy: boolean;
    readonly error: string | null;
  } | null;
  inFlightCount: number;
  duplicateNotes: ReadonlyArray<DuplicateRecord>;
}

const resetStores = () => {
  commentsStore.setState({ composers: {}, pulls: {}, sessions: {}, batches: {}, summaries: {} });
  setSessionComments(SESSION, { hostKey: "h1", sessionId: "s1", nextTurn: 3, sent: [] });
};

const runOpen = (app: CommentsApp, line: 12 | 20, withText: boolean): Reply => {
  const prev = composerOf(SESSION);
  const wasBusy = prev?.busy ?? false;

  if (withText) {
    const text = `n${++app.nextNote}`;

    openComposer(SESSION, anchorAt(line), { text });

    return { kind: "opened", line, text, fresh: true, wasBusy };
  }

  openComposer(SESSION, anchorAt(line));
  const next = composerOf(SESSION);
  const sameLine = prev !== undefined && prev.anchor.end === line;

  return { kind: "opened", line, text: next?.text ?? "", fresh: !sameLine, wasBusy };
};

const startSend = (
  app: CommentsApp,
  source: "sendFeedback" | "sendNow",
  run: () => Promise<Done>
) => {
  const beforeCount = app.inFlight.length;

  app.pendingSource = source;
  const done = run();

  app.pendingSource = null;
  const added = app.inFlight.length > beforeCount ? app.inFlight.at(-1) : undefined;

  if (added !== undefined) added.done = done;

  return { id: added?.id ?? null, notes: added?.notes ?? [] };
};

const answerDispatch = async (app: CommentsApp, index: number, ok: boolean): Promise<Reply> => {
  const req = app.inFlight[index];

  if (req === undefined) return { kind: "stale" };
  app.inFlight.splice(index, 1);

  if (ok) {
    for (const note of req.notes) app.succeededNotes.add(note);
    req.resolve(DISPATCH_OK);
  } else {
    req.resolve({ ok: false, error: { code: "CommandRejected", message: "offline" } });
  }

  await req.done;
  await Promise.resolve();

  return { kind: "answered", id: req.id, source: req.source, notes: req.notes, ok };
};

const commentsHost = host<CommentsApp, Act, Reply, Snap>({
  open() {
    resetStores();
    const bridge = installFakeBridge();

    const app: CommentsApp = {
      nextNote: 0,
      nextDispatchId: 0,
      pendingSource: null,
      inFlight: [],
      succeededNotes: new Set(),
      duplicateNotes: [],
    };

    bridge.answer("dispatch", (input) => {
      const notes = Predicate.isTagged(input.command, "SendFeedback")
        ? input.command.feedback.comments.map((c) => c.note)
        : [];

      const source = app.pendingSource ?? "sendFeedback";
      const composerNote = source === "sendNow" ? (composerOf(SESSION)?.text.trim() ?? null) : null;
      const activeNotes = new Set(app.inFlight.flatMap((d) => d.notes));

      for (const note of notes) {
        if (activeNotes.has(note) || app.succeededNotes.has(note)) {
          app.duplicateNotes.push({ note, source, composerNote });
        }
      }

      return new Promise<DispatchResult>((resolve) => {
        app.inFlight.push({
          id: ++app.nextDispatchId,
          source,
          notes,
          resolve,
          done: Promise.resolve({ ok: true }),
        });
      });
    });

    return app;
  },
  async act(app, a) {
    switch (a.op) {
      case "open":
        return runOpen(app, a.line, a.withText);
      case "addToFeedback": {
        const text = composerOf(SESSION)?.text.trim() ?? "";
        const res = await addToFeedback(SESSION);

        return { kind: "added", ok: res.ok, note: res.ok ? text : null };
      }

      case "remove": {
        const draft = batchOf(SESSION).comments[a.index];

        if (draft === undefined) return { kind: "removed", note: null };
        removeFeedback(SESSION, draft.id);

        return { kind: "removed", note: draft.note };
      }

      case "sendFeedback":
        return {
          kind: "startedSendFeedback",
          ...startSend(app, "sendFeedback", () => sendFeedback(SESSION)),
        };
      case "sendNow":
        return {
          kind: "startedSendNow",
          ...startSend(app, "sendNow", () => sendNow(SESSION)),
        };
      case "answer":
        return answerDispatch(app, a.index, a.ok);
    }
  },
  observe(app) {
    const c = composerOf(SESSION);

    return {
      batchNotes: batchOf(SESSION).comments.map((d) => d.note),
      composer:
        c === undefined ? null : { line: c.anchor.end, text: c.text, busy: c.busy, error: c.error },
      inFlightCount: app.inFlight.length,
      duplicateNotes: app.duplicateNotes.slice(),
    };
  },
  async close(app) {
    for (const req of app.inFlight.splice(0)) {
      req.resolve({ ok: false, error: { code: "CommandRejected", message: "closed" } });
      await req.done;
    }

    standInBridge(null);
    commentsStore.setState({ composers: {}, pulls: {}, sessions: {}, batches: {}, summaries: {} });
  },
});

interface State {
  expectedDrafts: string[];
  unsubmittedComposer: { readonly line: number; readonly text: string } | null;
  inFlightSendNow: number;
  draftAddedDuringSendNow: boolean;
  sendOkWithExtraDrafts: boolean;
  sendNowFailWithExtraDrafts: boolean;
  staleSendNowOk: boolean;
  staleSendNowFail: boolean;
  reopenedBusyNote: string | null;
}

const applyOpened = (state: State, r: Extract<Reply, { kind: "opened" }>) => {
  if (r.wasBusy && !r.fresh && r.text.trim() !== "") state.reopenedBusyNote = r.text.trim();

  if (r.fresh) {
    state.unsubmittedComposer = { line: r.line, text: r.text };
    state.staleSendNowOk = false;
    state.staleSendNowFail = false;
  }
};

const applyAnswered = (state: State, r: Extract<Reply, { kind: "answered" }>) => {
  const sent = new Set(r.notes);
  const unsentExpected = state.expectedDrafts.filter((n) => !sent.has(n));

  if (r.source === "sendNow") state.inFlightSendNow = Math.max(0, state.inFlightSendNow - 1);

  if (r.ok) {
    if (unsentExpected.length > 0) state.sendOkWithExtraDrafts = true;
    state.expectedDrafts = unsentExpected;

    if (r.source === "sendNow" && state.unsubmittedComposer !== null) state.staleSendNowOk = true;
  } else if (r.source === "sendNow") {
    if (unsentExpected.length > 0 || state.draftAddedDuringSendNow) {
      state.sendNowFailWithExtraDrafts = true;
    }

    if (state.unsubmittedComposer !== null) state.staleSendNowFail = true;
  }

  if (state.inFlightSendNow === 0) state.draftAddedDuringSendNow = false;
};

const checkDrafts = (state: DeepReadonly<State>, snap: Snap) => {
  const present = new Set(snap.batchNotes);
  const missing = state.expectedDrafts.filter((note) => !present.has(note));

  if (missing.length === 0) return;

  if (state.sendNowFailWithExtraDrafts) {
    knownBug("comments-failed-send-now-drops-new-drafts", { issue: "ENG-1441" });
  }

  if (state.sendOkWithExtraDrafts) {
    knownBug("comments-send-feedback-wipes-new-drafts", { issue: "ENG-1441" });
  }

  expect(missing.length, "no-draft-lost").toEqual(0);
};

const checkComposer = (state: DeepReadonly<State>, snap: Snap) => {
  if (state.unsubmittedComposer === null) return;

  if (snap.composer === null && state.staleSendNowOk) {
    knownBug("comments-with-composer-closes-wrong", { issue: "ENG-1441" });
  }

  expect(snap.composer !== null, "only-submitted-composer-closes").toEqual(true);

  if (snap.composer !== null) {
    if (snap.composer.error !== null && state.staleSendNowFail) {
      knownBug("comments-with-composer-patches-wrong", { issue: "ENG-1441" });
    }

    expect(snap.composer.error, "only-submitted-composer-patches").toEqual(null);
  }
};

export default test<Act, State, { comments: typeof commentsHost }>({
  id: "review-comments-actions",
  maxSteps: 12,
  concurrency: 2,
  hosts: { comments: commentsHost },
  state: () => ({
    expectedDrafts: [],
    unsubmittedComposer: null,
    inFlightSendNow: 0,
    draftAddedDuringSendNow: false,
    sendOkWithExtraDrafts: false,
    sendNowFailWithExtraDrafts: false,
    staleSendNowOk: false,
    staleSendNowFail: false,
    reopenedBusyNote: null,
  }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.comments;

    const out: Choice<Act>[] = [
      choice<Act>({ op: "open", line: 12, withText: true }, 2),
      choice<Act>({ op: "open", line: 20, withText: true }, 2),
      choice<Act>({ op: "open", line: 12, withText: false }),
      choice<Act>({ op: "open", line: 20, withText: false }),
    ];

    if (snap.composer !== null) {
      out.push(choice<Act>({ op: "addToFeedback" }, 3));
      out.push(choice<Act>({ op: "sendNow" }, 3));
    }

    if (snap.batchNotes.length > 0) {
      out.push(choice<Act>({ op: "sendFeedback" }, 3));
      out.push(choice<Act>({ op: "remove", index: 0 }));
    }

    for (let index = 0; index < snap.inFlightCount; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 3));
      out.push(choice<Act>({ op: "answer", index, ok: false }, 3));
    }

    return out;
  },
  act(w, a) {
    w.hosts.comments.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: the host's Reply union matches every return value of commentsHost.act.
    const r = raw as Reply;

    switch (r.kind) {
      case "opened":
        applyOpened(w.state, r);

        return;
      case "added":
        if (r.ok && r.note !== null) {
          w.state.expectedDrafts.push(r.note);
          w.state.unsubmittedComposer = null;

          if (w.state.inFlightSendNow > 0) w.state.draftAddedDuringSendNow = true;
        }

        return;
      case "removed":
        if (r.note !== null) {
          w.state.expectedDrafts = w.state.expectedDrafts.filter((n) => n !== r.note);
        }

        return;
      case "startedSendNow":
        if (r.id !== null) {
          w.state.unsubmittedComposer = null;
          w.state.inFlightSendNow += 1;
        }

        return;
      case "answered":
        applyAnswered(w.state, r);

        return;
      default:
        return;
    }
  },
  check(w) {
    const snap = w.snapshots.comments;

    checkDrafts(w.state, snap);
    checkComposer(w.state, snap);

    if (snap.duplicateNotes.length > 0) {
      const fromReopen = snap.duplicateNotes.some(
        (d) =>
          d.source === "sendNow" && d.composerNote === d.note && d.note === w.state.reopenedBusyNote
      );

      if (fromReopen) knownBug("comments-open-composer-resets-busy", { issue: "ENG-1441" });
      knownBug("comments-concurrent-send-feedback-duplicates", { issue: "ENG-1441" });
    }

    expect(snap.duplicateNotes.length, "comment-sent-at-most-once").toEqual(0);
  },
});
