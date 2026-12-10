import "../../../test/dom.testing.ts";
import { act as reactAct, cleanup, render } from "@testing-library/react";
import { Predicate } from "effect";
import { createElement, useEffect } from "react";
import { choice, expect, host, knownBug, test, type Choice } from "@anomaly/tear/mbt";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import { standInBridge } from "../../bridge.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import {
  type CommentDraft,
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
  hasDraft: boolean;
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
  | { kind: "opened"; line: 12 | 20; sameLine: boolean; wasBusy: boolean; keptText: string }
  | { kind: "edited"; text: string | null }
  | { kind: "discarded" }
  | { kind: "posted"; id: number | null; body: string | null }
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
  const prev = app.hasDraft ? app.draft : undefined;
  const sameLine = prev !== undefined && lineOf(prev) === line;
  const wasBusy = prev?.busy ?? false;

  openCommentDraft(HOST_KEY, app.sessionId, anchorAt(line));
  app.hasDraft = true;

  return { kind: "opened", line, sameLine, wasBusy, keptText: sameLine ? (prev?.text ?? "") : "" };
};

const startPost = (app: SessionCommentsApp): Reply => {
  const beforeCount = app.inFlight.length;
  const done = postCommentDraft(HOST_KEY, app.sessionId);
  const added = app.inFlight.length > beforeCount ? app.inFlight.at(-1) : undefined;

  if (added !== undefined) added.done = done;

  return { kind: "posted", id: added?.id ?? null, body: added?.body ?? null };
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
      hasDraft: false,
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
      case "edit": {
        if (!app.hasDraft) return { kind: "edited", text: null };
        const text = `c${++app.nextText}`;

        editCommentDraft(HOST_KEY, app.sessionId, text);

        return { kind: "edited", text };
      }

      case "discard":
        discardCommentDraft(HOST_KEY, app.sessionId);
        app.hasDraft = false;

        return { kind: "discarded" };
      case "post":
        return startPost(app);
      case "answer":
        return answerPost(app, a.index, a.ok);
    }
  },
  async settle(app) {
    await flushReact();
    app.hasDraft = app.draft !== undefined;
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

interface State {
  unsubmittedDraft: { readonly line: number; readonly text: string } | null;
  discarded: boolean;
  inFlightPosts: number;
  stalePostOk: boolean;
  stalePostFail: boolean;
  reopenedInFlight: boolean;
}

const applyOpened = (state: State, r: Extract<Reply, { kind: "opened" }>) => {
  state.discarded = false;

  if (r.sameLine && (r.wasBusy || state.inFlightPosts > 0)) state.reopenedInFlight = true;

  if (!r.sameLine) {
    state.unsubmittedDraft = { line: r.line, text: "" };
    state.stalePostOk = false;
    state.stalePostFail = false;
  }
};

const applyAnswered = (state: State, r: Extract<Reply, { kind: "answered" }>) => {
  state.inFlightPosts = Math.max(0, state.inFlightPosts - 1);

  if (r.ok && state.unsubmittedDraft !== null) state.stalePostOk = true;

  if (!r.ok && (state.unsubmittedDraft !== null || state.discarded)) state.stalePostFail = true;
};

const checkUnsubmittedDraft = (state: State, snap: Snap) => {
  if (state.unsubmittedDraft === null) return;

  if (snap.draft === null && state.stalePostOk) {
    knownBug("session-post-closes-wrong-draft", { issue: "ENG-1441" });
  }

  expect(snap.draft !== null, "only-submitted-draft-closes").toEqual(true);

  if (snap.draft !== null) {
    if (snap.draft.text !== state.unsubmittedDraft.text && state.stalePostFail) {
      knownBug("session-post-overwrites-draft", { issue: "ENG-1441" });
    }

    expect(snap.draft.text, "stale-post-does-not-overwrite-draft").toEqual(
      state.unsubmittedDraft.text
    );
  }
};

export default test<Act, State, { session: typeof sessionCommentsHost }>({
  id: "review-comments-session",
  maxSteps: 12,
  concurrency: 2,
  hosts: { session: sessionCommentsHost },
  state: () => ({
    unsubmittedDraft: null,
    discarded: false,
    inFlightPosts: 0,
    stalePostOk: false,
    stalePostFail: false,
    reopenedInFlight: false,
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
        if (r.text !== null) {
          w.state.discarded = false;
          w.state.unsubmittedDraft = { line: w.snapshots.session.draft?.line ?? 12, text: r.text };
          w.state.stalePostOk = false;
          w.state.stalePostFail = false;
        }

        return;
      case "discarded":
        w.state.unsubmittedDraft = null;
        w.state.discarded = true;
        w.state.stalePostFail = false;

        return;
      case "posted":
        if (r.id !== null) {
          w.state.unsubmittedDraft = null;
          w.state.discarded = false;
          w.state.inFlightPosts += 1;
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

    checkUnsubmittedDraft(w.state, snap);

    if (w.state.discarded) {
      if (snap.draft !== null && w.state.stalePostFail) {
        knownBug("session-post-resurrects-discarded", { issue: "ENG-1441" });
      }

      expect(snap.draft, "failed-post-does-not-resurrect-discarded").toEqual(null);
    }

    if (snap.duplicateBodies.length > 0 && w.state.reopenedInFlight) {
      knownBug("session-open-draft-resets-busy", { issue: "ENG-1441" });
    }

    expect(snap.duplicateBodies.length, "draft-sent-at-most-once").toEqual(0);
  },
});
