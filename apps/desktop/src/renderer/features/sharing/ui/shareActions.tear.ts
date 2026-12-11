/**
 * The share sheet's invite under interleavings (14-7, ADR 0143): Share pressed again while one is
 * out, replies in any order, and the sheet closed and opened again between a press and its reply.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { SessionId } from "@polaris/protocol";
import { Option } from "effect";
import type { Result } from "../../../../shared/api.ts";
import type { ShareView } from "../../../../shared/sharingContract.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { closeSheet, inviteState, sendInvite, sheetKey, shareActions } from "./shareActions.ts";

const LOGINS = ["octocat", "hubot"] as const;

interface Call {
  readonly resolve: (result: Result<ShareView>) => void;
  readonly done: Promise<Option.Option<unknown>>;
}

interface App {
  readonly hostKey: string;
  readonly calls: Array<Call | undefined>;
  /** The logins `sharing.share` was sent, in order. */
  readonly sent: string[];
  /** Whether the last reply's `sendInvite` answered `Some`. */
  landed: boolean | null;
  readonly get: () => string;
}

type Act =
  | { readonly op: "press"; readonly login: (typeof LOGINS)[number] }
  | { readonly op: "close" }
  | { readonly op: "reply"; readonly index: number; readonly ok: boolean };

interface Snap {
  readonly invite: string;
  readonly sent: ReadonlyArray<string>;
  readonly out: number;
  readonly landed: boolean | null;
}

const SESSION = SessionId.make("s1");

let trial = 0;

const share = (login: string): ShareView => ({
  id: `share-${login}`,
  person: { login, name: null, avatar: null },
  role: "contributor",
  createdAt: "2026-12-01T00:00:00Z",
  expiresAt: "2026-12-31T00:00:00Z",
  revokedAt: null,
  live: true,
  log: [],
});

const sheet = host<App, Act, null, Snap>({
  open() {
    const hostKey = `tear-share-${++trial}`;
    const bridge = installFakeBridge();
    const calls: App["calls"] = [];
    const sent: string[] = [];

    bridge.answerOk("sharing.sharedSessions", []);
    bridge.answer("sharing.share", ({ login }) => {
      sent.push(login);

      return new Promise((resolve) => {
        calls.push({ resolve, done: Promise.resolve(Option.none()) });
      });
    });

    return {
      hostKey,
      calls,
      sent,
      landed: null,
      get: () => inviteState(sheetKey(hostKey, SESSION)),
    };
  },
  async act(app, a) {
    if (a.op === "press") {
      const before = app.calls.length;

      const done = sendInvite({
        hostKey: app.hostKey,
        sessionId: SESSION,
        workspaceId: "w1",
        title: "Fix",
        accountId: "a1",
        login: a.login,
        role: "contributor",
        expiresAt: null,
      });

      await Promise.resolve();
      const call = app.calls[before];

      if (call !== undefined) app.calls[before] = { ...call, done };
    } else if (a.op === "close") closeSheet(app.hostKey, SESSION);
    else {
      const call = app.calls[a.index];

      app.calls[a.index] = undefined;

      if (call === undefined) return null;
      call.resolve(
        a.ok
          ? { ok: true, value: share("x") }
          : { ok: false, error: { code: "PersonNotFound", message: "" } }
      );
      app.landed = Option.isSome(await call.done);
    }

    await new Promise((resolve) => setTimeout(resolve, 0));

    return null;
  },
  observe: (app) => ({
    invite: app.get(),
    sent: [...app.sent],
    out: app.calls.filter((c) => c !== undefined).length,
    landed: app.landed,
  }),
  close() {
    shareActions.clear();
    standInBridge(null);
  },
});

interface State {
  /** The sheet's current invite: its request index while out, and how the last one ended. */
  invite: "idle" | "pending" | "done" | "failed";
  current: number | null;
  sent: string[];
  /** Requests not answered yet. */
  out: number[];
  landed: boolean | null;
}

export default test<Act, State, { sheet: typeof sheet }>({
  id: "share-sheet-invite",
  maxSteps: 10,
  hosts: { sheet },
  state: () => ({ invite: "idle", current: null, sent: [], out: [], landed: null }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      ...LOGINS.map((login) => choice<Act>({ op: "press", login }, 3)),
      choice<Act>({ op: "close" }, 1),
    ];

    for (const index of w.state.out) {
      out.push(choice<Act>({ op: "reply", index, ok: true }, 3));
      out.push(choice<Act>({ op: "reply", index, ok: false }, 2));
    }

    return out;
  },
  act(w, a) {
    const s = w.state;

    if (a.op === "press") {
      // One invite out per sheet: a press while one is out sends nothing.
      if (s.invite !== "pending") {
        s.current = s.sent.length;
        s.out.push(s.sent.length);
        s.sent.push(a.login);
        s.invite = "pending";
      }
    } else if (a.op === "close") {
      s.invite = "idle";
      s.current = null;
    } else {
      s.out = s.out.filter((i) => i !== a.index);
      const mine = s.current === a.index;

      if (mine) {
        s.invite = a.ok ? "done" : "failed";
        s.current = null;
      }

      s.landed = mine;
    }

    w.hosts.sheet.send(a);
  },
  check(w) {
    const snap = w.snapshots.sheet;

    expect(snap.sent, "each-press-sends-at-most-once-with-its-login").toEqual(w.state.sent);
    expect(snap.invite, "the-sheet-shows-only-its-own-invite").toEqual(w.state.invite);
    expect(snap.landed, "a-reply-after-close-lands-nowhere").toEqual(w.state.landed);
    expect(snap.out, "every-request-is-answered-once").toEqual(w.state.out.length);
  },
});
