import "../../../test/dom.testing.ts";
import { act as reactAct, cleanup, render } from "@testing-library/react";
import { Predicate } from "effect";
import { createElement, useEffect } from "react";
import { choice, expect, host, test, type Choice, type DeepReadonly } from "@anomaly/tear/mbt";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import { standInBridge } from "../../bridge.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import {
  type CommentDraft,
  commentDraftOf,
  discardCommentDraft,
  type DraftAnchor,
  editCommentDraft,
  openCommentDraft,
  postCommentDraft,
  useCommentDraft,
} from "./session.ts";

const HOST_KEY = "h1";

type DispatchResult = Result<RequestOutput<"dispatch">>;

const DISPATCH_OK: DispatchResult = { ok: true, value: { sequence: null } };

let nextTrial = 0;

const anchorAt = (line: 12 | 20): DraftAnchor => ({
  kind: "lines",
  turnId: "turn-1",
  path: "src/serve.ts",
  side: "new",
  start: line,
  end: line,
  code: `line_${line}()`,
});

interface PendingPost {
  readonly id: number;
  readonly body: string;
  readonly resolve: (result: DispatchResult) => void;
  done: Promise<unknown>;
}

interface SessionCommentsApp {
  readonly sessionId: string;
  nextText: number;
  nextPostId: number;
  draft: CommentDraft | undefined;
  inFlight: PendingPost[];
  succeededBodies: Set<string>;
  duplicateBodies: string[];
  unmount: () => void;
}

type Act =
  | { op: "open"; line: 12 | 20 }
  | { op: "edit" }
  | { op: "discard" }
  | { op: "post" }
  | { op: "answer"; index: number; ok: boolean };

type Reply =
  | { kind: "opened"; line: 12 | 20 }
  | { kind: "edited"; line: number; text: string | null }
  | { kind: "discarded" }
  | { kind: "posted"; id: number | null; line: number; body: string | null }
  | { kind: "answered"; id: number; body: string; ok: boolean }
  | { kind: "stale" };

interface Snap {
  draft: {
    readonly line: number;
    readonly text: string;
    readonly busy: boolean;
    readonly error: string | null;
  } | null;
  inFlightCount: number;
  duplicateBodies: ReadonlyArray<string>;
}

const Harness = ({
  sessionId,
  onDraft,
}: {
  readonly sessionId: string;
  readonly onDraft: (draft: CommentDraft | undefined) => void;
}) => {
  const draft = useCommentDraft(HOST_KEY, sessionId);

  useEffect(() => {
    onDraft(draft);
  }, [draft, onDraft]);

  return null;
};

const flushReact = async () => {
  await reactAct(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const lineOf = (draft: CommentDraft): number => draft.anchor.end;

const openDraft = (app: SessionCommentsApp, line: 12 | 20): Reply => {
  openCommentDraft(HOST_KEY, app.sessionId, anchorAt(line));

  return { kind: "opened", line };
};

const editDraft = (app: SessionCommentsApp): Reply => {
  const current = commentDraftOf(HOST_KEY, app.sessionId);

  if (current === undefined) return { kind: "edited", line: 0, text: null };
  const text = `c${++app.nextText}`;

  editCommentDraft(HOST_KEY, app.sessionId, text);

  return { kind: "edited", line: lineOf(current), text };
};

const startPost = (app: SessionCommentsApp): Reply => {
  const line = commentDraftOf(HOST_KEY, app.sessionId)?.anchor.end ?? 0;
  const beforeCount = app.inFlight.length;
  const done = postCommentDraft(HOST_KEY, app.sessionId);
  const added = app.inFlight.length > beforeCount ? app.inFlight.at(-1) : undefined;

  if (added !== undefined) added.done = done;

  return { kind: "posted", id: added?.id ?? null, line, body: added?.body ?? null };
};

const answerPost = async (app: SessionCommentsApp, index: number, ok: boolean): Promise<Reply> => {
  const req = app.inFlight[index];

  if (req === undefined) return { kind: "stale" };
  app.inFlight.splice(index, 1);

  if (ok) {
    app.succeededBodies.add(req.body);
    req.resolve(DISPATCH_OK);
  } else {
    req.resolve({ ok: false, error: { code: "CommandRejected", message: "offline" } });
  }

  await req.done;
  await Promise.resolve();

  return { kind: "answered", id: req.id, body: req.body, ok };
};

const sessionCommentsHost = host<SessionCommentsApp, Act, Reply, Snap>({
  async open() {
    cleanup();
    const sessionId = `s${++nextTrial}`;
    const bridge = installFakeBridge();

    const app: SessionCommentsApp = {
      sessionId,
      nextText: 0,
      nextPostId: 0,
      draft: undefined,
      inFlight: [],
      succeededBodies: new Set(),
      duplicateBodies: [],
      unmount: () => undefined,
    };

    bridge.answer("dispatch", (input) => {
      const body = Predicate.isTagged(input.command, "AddComment") ? input.command.body : "";
      const activeBodies = new Set(app.inFlight.map((p) => p.body));

      if (body !== "" && (activeBodies.has(body) || app.succeededBodies.has(body))) {
        app.duplicateBodies.push(body);
      }

      return new Promise<DispatchResult>((resolve) => {
        app.inFlight.push({
          id: ++app.nextPostId,
          body,
          resolve,
          done: Promise.resolve(),
        });
      });
    });

    const onDraft = (draft: CommentDraft | undefined) => {
      app.draft = draft;
    };

    const rendered = render(createElement(Harness, { sessionId, onDraft }));

    app.unmount = rendered.unmount;
    await flushReact();

    return app;
  },
  act(app, a) {
    switch (a.op) {
      case "open":
        return openDraft(app, a.line);
      case "edit":
        return editDraft(app);
      case "discard":
        discardCommentDraft(HOST_KEY, app.sessionId);

        return { kind: "discarded" };
      case "post":
        return startPost(app);
      case "answer":
        return answerPost(app, a.index, a.ok);
    }
  },
  async settle() {
    await flushReact();
  },
  observe(app) {
    return {
      draft:
        app.draft === undefined
          ? null
          : {
              line: lineOf(app.draft),
              text: app.draft.text,
              busy: app.draft.busy,
              error: app.draft.error,
            },
      inFlightCount: app.inFlight.length,
      duplicateBodies: app.duplicateBodies.slice(),
    };
  },
  async close(app) {
    for (const req of app.inFlight.splice(0)) {
      req.resolve({ ok: false, error: { code: "CommandRejected", message: "closed" } });
      await req.done;
    }

    discardCommentDraft(HOST_KEY, app.sessionId);
    await flushReact();
    reactAct(() => {
      app.unmount();
      cleanup();
    });
    standInBridge(null);
  },
});

interface Tracked {
  readonly line: number;
  readonly text: string;
}

interface State {
  /** Opened or edited, not posted since: idle, without an error. */
  unsubmittedDraft: Tracked | null;
  /** Posted and untouched since: busy until the Host answers. */
  posting: (Tracked & { readonly id: number }) | null;
  /** Its post was refused: back, idle, with the Host's reason. */
  refused: Tracked | null;
  /** Discarded, or posted and taken: no draft. */
  discarded: boolean;
}

const track = (state: State, next: Partial<State>) => {
  state.unsubmittedDraft = null;
  state.posting = null;
  state.refused = null;
  state.discarded = false;
  Object.assign(state, next);
};

/** The text the user has in the draft now, by the model: kept through a refusal. */
const heldText = (state: State) => (state.unsubmittedDraft ?? state.refused)?.text ?? "";

/** A post in flight holds the draft where it is; otherwise it moves there with its text and reason. */
const applyOpened = (state: State, r: Extract<Reply, { kind: "opened" }>) => {
  if (state.posting !== null) return;
  const moved = { line: r.line, text: heldText(state) };

  track(state, state.refused === null ? { unsubmittedDraft: moved } : { refused: moved });
};

const applyAnswered = (state: State, r: Extract<Reply, { kind: "answered" }>) => {
  const posting = state.posting;

  if (posting === null || posting.id !== r.id) return;

  if (r.ok) track(state, { discarded: true });
  else track(state, { refused: { line: posting.line, text: posting.text } });
};

type Seen = Snap["draft"];

const placeOf = (draft: Seen) => (draft === null ? null : { line: draft.line, text: draft.text });

const checkUnsubmittedDraft = (state: DeepReadonly<State>, draft: Seen) => {
  const expected = state.unsubmittedDraft;

  if (expected === null) return;
  expect(placeOf(draft), "stale-post-does-not-move-or-overwrite-draft").toEqual(expected);
  expect(draft !== null, "only-submitted-draft-closes").toEqual(true);
  expect(draft?.busy ?? false, "unsubmitted-draft-is-idle").toEqual(false);
  expect(draft?.error ?? null, "stale-post-does-not-patch-draft").toEqual(null);
};

const checkPosting = (state: DeepReadonly<State>, draft: Seen) => {
  const posting = state.posting;

  if (posting === null) return;
  expect(placeOf(draft), "posting-draft-stays").toEqual({ line: posting.line, text: posting.text });
  expect(draft?.busy ?? false, "posting-draft-is-busy").toEqual(true);
};

const checkRefused = (state: DeepReadonly<State>, draft: Seen) => {
  if (state.refused === null) return;
  expect(placeOf(draft), "refused-post-returns-its-draft").toEqual(state.refused);
  expect(draft?.busy ?? true, "refused-draft-is-idle").toEqual(false);
  expect(draft?.error !== null, "refused-draft-shows-reason").toEqual(true);
};

export default test<Act, State, { session: typeof sessionCommentsHost }>({
  id: "review-comments-session",
  maxSteps: 12,
  concurrency: 2,
  hosts: { session: sessionCommentsHost },
  state: () => ({
    unsubmittedDraft: null,
    posting: null,
    refused: null,
    discarded: false,
  }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.session;

    const out: Choice<Act>[] = [
      choice<Act>({ op: "open", line: 12 }, 2),
      choice<Act>({ op: "open", line: 20 }, 2),
    ];

    if (snap.draft !== null) {
      out.push(choice<Act>({ op: "edit" }, 3));
      out.push(choice<Act>({ op: "post" }, 3));
      out.push(choice<Act>({ op: "discard" }));
    }

    for (let index = 0; index < snap.inFlightCount; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 3));
      out.push(choice<Act>({ op: "answer", index, ok: false }, 3));
    }

    return out;
  },
  act(w, a) {
    w.hosts.session.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: the host's Reply union matches every return value of sessionCommentsHost.act.
    const r = raw as Reply;

    switch (r.kind) {
      case "opened":
        applyOpened(w.state, r);

        return;
      case "edited":
        // Typing while it posts changes nothing: what lands is what was posted.
        if (r.text !== null && w.state.posting === null)
          track(w.state, { unsubmittedDraft: { line: r.line, text: r.text } });

        return;
      case "discarded":
        // Discard waits for the Host's answer, so a refusal still has its draft.
        if (w.state.posting === null) track(w.state, { discarded: true });

        return;
      case "posted":
        if (r.id !== null && r.body !== null) {
          track(w.state, { posting: { id: r.id, line: r.line, text: r.body } });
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
    const snap = w.snapshots.session;

    checkUnsubmittedDraft(w.state, snap.draft);
    checkPosting(w.state, snap.draft);
    checkRefused(w.state, snap.draft);

    if (w.state.discarded) {
      expect(snap.draft, "failed-post-does-not-resurrect-discarded").toEqual(null);
    }

    expect(snap.duplicateBodies.length, "draft-sent-at-most-once").toEqual(0);
  },
});
