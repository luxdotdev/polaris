import "../../../test/dom.testing.ts";
import { Predicate } from "effect";
import { choice, expect, host, test, type Choice, type DeepReadonly } from "@anomaly/tear/mbt";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import { standInBridge } from "../../bridge.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { addToFeedback, type Done, removeFeedback, sendFeedback, sendNow } from "./actions.ts";
import {
  batchOf,
  clearComposers,
  type ComposerAnchor,
  commentsStore,
  composerOf,
  openComposer,
  patchComposer,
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
  /** The composer's note each "Send now" dispatch carried, by dispatch id. */
  nowNotes: Map<number, string>;
}

type Act =
  | { op: "open"; line: 12 | 20; withText: boolean }
  | { op: "edit" }
  | { op: "addToFeedback" }
  | { op: "remove"; index: number }
  | { op: "sendFeedback" }
  | { op: "sendNow" }
  | { op: "answer"; index: number; ok: boolean };

type Reply =
  | { kind: "opened"; line: 12 | 20; seed: string | null }
  | { kind: "edited"; text: string }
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
      nowNote: string | null;
      composer: { readonly line: number; readonly text: string } | null;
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
  commentsStore.setState({ pulls: {}, sessions: {}, batches: {}, summaries: {} });
  clearComposers();
  setSessionComments(SESSION, { hostKey: "h1", sessionId: "s1", nextTurn: 3, sent: [] });
};

const runOpen = (app: CommentsApp, line: 12 | 20, withText: boolean): Reply => {
  if (withText) {
    const text = `n${++app.nextNote}`;

    openComposer(SESSION, anchorAt(line), { text });

    return { kind: "opened", line, seed: text };
  }

  openComposer(SESSION, anchorAt(line));

  return { kind: "opened", line, seed: null };
};

/** Types into the open composer, as its textarea would if it weren't read-only while sending. */
const runEdit = (app: CommentsApp): Reply => {
  if (composerOf(SESSION) === undefined) return { kind: "stale" };
  const text = `e${++app.nextNote}`;

  patchComposer(SESSION, { text });

  return { kind: "edited", text };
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
  const nowNote = app.nowNotes.get(req.id) ?? null;
  const c = composerOf(SESSION);

  app.nowNotes.delete(req.id);

  return {
    kind: "answered",
    id: req.id,
    source: req.source,
    notes: req.notes,
    ok,
    nowNote,
    composer: c === undefined ? null : { line: c.anchor.end, text: c.text },
  };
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
      nowNotes: new Map(),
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
      case "edit":
        return runEdit(app);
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
      case "sendNow": {
        const note = composerOf(SESSION)?.text.trim() ?? "";
        const started = startSend(app, "sendNow", () => sendNow(SESSION));

        if (started.id !== null) app.nowNotes.set(started.id, note);

        return { kind: "startedSendNow", ...started };
      }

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
    commentsStore.setState({ pulls: {}, sessions: {}, batches: {}, summaries: {} });
    clearComposers();
  },
});

/** The composer as the model expects it: closed (null), writing, or sending one dispatch. */
interface Tracked {
  readonly line: number;
  readonly text: string;
  /** The dispatch carrying it while it sends; a send can't be edited, moved or closed. */
  readonly sending: number | null;
  readonly refused: boolean;
}

interface State {
  expectedDrafts: string[];
  composer: Tracked | null;
  /** The dispatches started and not yet answered: one owner means at most one. */
  outstanding: number[];
}

const applyOpened = (state: State, r: Extract<Reply, { kind: "opened" }>) => {
  const current = state.composer;

  if (current?.sending != null) return;

  // A seed replaces the comment; a bare open moves it there with its text and reason.
  state.composer =
    r.seed === null
      ? {
          line: r.line,
          text: current?.text ?? "",
          sending: null,
          refused: current?.refused ?? false,
        }
      : { line: r.line, text: r.seed, sending: null, refused: false };
};

const applyEdited = (state: State, r: Extract<Reply, { kind: "edited" }>) => {
  const current = state.composer;

  if (current === null || current.sending !== null) return;
  state.composer = { ...current, text: r.text, refused: false };
};

const applyAnswered = (state: State, r: Extract<Reply, { kind: "answered" }>) => {
  const current = state.composer;
  const mine = current !== null && current.sending === r.id;

  state.outstanding = state.outstanding.filter((id) => id !== r.id);

  if (r.ok) {
    const sent = new Set(r.notes);

    state.expectedDrafts = state.expectedDrafts.filter((n) => !sent.has(n));

    if (mine) state.composer = null;
  } else if (mine) {
    state.composer = { ...current, sending: null, refused: true };
  }
};

const checkDrafts = (state: DeepReadonly<State>, snap: Snap) => {
  const present = new Set(snap.batchNotes);
  const missing = state.expectedDrafts.filter((note) => !present.has(note));

  expect(missing, "no-draft-lost").toEqual([]);
};

const checkComposer = (state: DeepReadonly<State>, snap: Snap) => {
  const expected = state.composer;
  const seen = snap.composer;

  expect(seen === null, "composer-closes-only-when-sent-or-closed").toEqual(expected === null);

  if (expected === null || seen === null) return;
  expect({ line: seen.line, text: seen.text }, "composer-holds-what-was-written").toEqual({
    line: expected.line,
    text: expected.text,
  });
  expect(seen.busy, "composer-busy-exactly-while-sending").toEqual(expected.sending !== null);
  expect(seen.error !== null, "refusal-shows-in-its-composer").toEqual(expected.refused);
};

export default test<Act, State, { comments: typeof commentsHost }>({
  id: "review-comments-actions",
  maxSteps: 12,
  concurrency: 2,
  hosts: { comments: commentsHost },
  state: () => ({
    expectedDrafts: [],
    composer: null,
    outstanding: [],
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
      out.push(choice<Act>({ op: "edit" }, snap.composer.busy ? 4 : 1));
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
      case "edited":
        applyEdited(w.state, r);

        return;
      case "added":
        if (r.ok && r.note !== null) {
          w.state.expectedDrafts.push(r.note);
          w.state.composer = null;
        }

        return;
      case "removed":
        if (r.note !== null)
          w.state.expectedDrafts = w.state.expectedDrafts.filter((n) => n !== r.note);

        return;
      case "startedSendFeedback":
        if (r.id !== null) w.state.outstanding.push(r.id);

        return;
      case "startedSendNow":
        if (r.id !== null) w.state.outstanding.push(r.id);

        // Another send is out: Send now leaves the composer as it was.
        if (r.id !== null && w.state.composer !== null)
          w.state.composer = { ...w.state.composer, sending: r.id, refused: false };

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

    expect(snap.duplicateNotes.length, "comment-sent-at-most-once").toEqual(0);
    expect(snap.inFlightCount <= 1, "one-send-in-flight-per-subject").toEqual(true);
  },
});
