/**
 * The share sheet's invite and a person's renew, revoke or new role under interleavings (14-7, ADR 0143):
 * presses while one is out, replies in any order, the sheet closed between a press and its reply,
 * and shares read again only after a change the Host took.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { SessionId, ShareId } from "@polaris/protocol";
import { Option } from "effect";
import type { Result } from "../../../../shared/api.ts";
import type { ShareView } from "../../../../shared/sharingContract.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { refreshSharedSessions, resetSharedSessions } from "../data/feeds.ts";
import {
  actOnPerson,
  closeSheet,
  inviteState,
  type PersonAct,
  personState,
  sendInvite,
  sheetKey,
  shareActions,
} from "./shareActions.ts";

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
  /** Each renew or revoke's resolver while it is out. */
  readonly acts: Array<((ok: boolean) => void) | undefined>;
  readonly acted: PersonAct[];
  readonly reads: () => number;
}

type Act =
  | { readonly op: "press"; readonly login: (typeof LOGINS)[number] }
  | { readonly op: "close" }
  | { readonly op: "reply"; readonly index: number; readonly ok: boolean }
  | { readonly op: "person"; readonly act: PersonAct }
  | { readonly op: "personReply"; readonly index: number; readonly ok: boolean };

interface Snap {
  readonly invite: string;
  readonly sent: ReadonlyArray<string>;
  readonly out: number;
  readonly landed: boolean | null;
  readonly person: string;
  readonly acted: ReadonlyArray<PersonAct>;
  readonly reads: number;
}

const SHARE = ShareId.make("share-octocat");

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

    const acts: App["acts"] = [];
    const acted: PersonAct[] = [];

    const held = (act: PersonAct) => () => {
      acted.push(act);

      return new Promise<Result<ShareView>>((resolve) => {
        acts.push((ok) =>
          resolve(
            ok
              ? { ok: true, value: share("octocat") }
              : { ok: false, error: { code: "Unavailable", message: "Host away" } }
          )
        );
      });
    };

    bridge.answerOk("sharing.sharedSessions", []);
    bridge.answer("sharing.renew", held("renew"));
    bridge.answer("sharing.revoke", held("revoke"));
    bridge.answer("sharing.setRole", ({ role }) => held(role)());
    // The header read this Host's shares at its connection.
    void refreshSharedSessions(hostKey, 1);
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
      acts,
      acted,
      reads: () => bridge.sent("sharing.sharedSessions").length,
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
    else if (a.op === "person") void actOnPerson(app.hostKey, SHARE, a.act);
    else if (a.op === "personReply") {
      const resolve = app.acts[a.index];

      app.acts[a.index] = undefined;
      resolve?.(a.ok);
    } else {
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
    person: personState(app.hostKey, SHARE),
    acted: [...app.acted],
    reads: app.reads(),
  }),
  close() {
    shareActions.clear();
    resetSharedSessions();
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
  /** The person's renew or revoke: its index while out, and how the last one ended. */
  person: "idle" | "pending" | "done" | "failed";
  personCurrent: number | null;
  acted: PersonAct[];
  personOut: number[];
  /** Shared-sessions reads: the header's, then one per change the Host took. */
  reads: number;
}

/** The sheet's invite: one out at a time, and only its own reply lands. */
const invite = (s: State, a: Act) => {
  if (a.op === "press") {
    // One invite out per sheet: a press while one is out sends nothing.
    if (s.invite !== "pending") {
      s.current = s.sent.length;
      s.out.push(s.sent.length);
      s.sent.push(a.login);
      s.invite = "pending";
    }
  } else if (a.op === "reply") {
    s.out = s.out.filter((i) => i !== a.index);
    const mine = s.current === a.index;

    if (mine) {
      s.invite = a.ok ? "done" : "failed";
      s.current = null;
    }

    s.landed = mine;

    if (a.ok) s.reads += 1;
  }
};

/** The person's renew or revoke, the same way; only a change the Host took is read again. */
const person = (s: State, a: Act) => {
  if (a.op === "person") {
    // One renew or revoke out per person: a press while one is out sends nothing.
    if (s.person !== "pending") {
      s.personCurrent = s.acted.length;
      s.personOut.push(s.acted.length);
      s.acted.push(a.act);
      s.person = "pending";
    }
  } else if (a.op === "personReply") {
    s.personOut = s.personOut.filter((i) => i !== a.index);

    if (s.personCurrent === a.index) {
      s.person = a.ok ? "done" : "failed";
      s.personCurrent = null;
    }

    if (a.ok) s.reads += 1;
  }
};

const model = (s: State, a: Act) => {
  if (a.op === "close") {
    s.invite = "idle";
    s.current = null;
    s.person = "idle";
    s.personCurrent = null;
  }

  invite(s, a);
  person(s, a);
};

export default test<Act, State, { sheet: typeof sheet }>({
  id: "share-sheet-invite",
  maxSteps: 10,
  hosts: { sheet },
  state: () => ({
    invite: "idle",
    current: null,
    sent: [],
    out: [],
    landed: null,
    person: "idle",
    personCurrent: null,
    acted: [],
    personOut: [],
    reads: 1,
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      ...LOGINS.map((login) => choice<Act>({ op: "press", login }, 3)),
      choice<Act>({ op: "close" }, 1),
      choice<Act>({ op: "person", act: "renew" }, 2),
      choice<Act>({ op: "person", act: "revoke" }, 2),
      choice<Act>({ op: "person", act: "commenter" }, 2),
    ];

    for (const index of w.state.personOut) {
      out.push(choice<Act>({ op: "personReply", index, ok: true }, 3));
      out.push(choice<Act>({ op: "personReply", index, ok: false }, 3));
    }

    for (const index of w.state.out) {
      out.push(choice<Act>({ op: "reply", index, ok: true }, 3));
      out.push(choice<Act>({ op: "reply", index, ok: false }, 2));
    }

    return out;
  },
  act(w, a) {
    model(w.state, a);
    w.hosts.sheet.send(a);
  },
  check(w) {
    const snap = w.snapshots.sheet;

    expect(snap.sent, "each-press-sends-at-most-once-with-its-login").toEqual(w.state.sent);
    expect(snap.invite, "the-sheet-shows-only-its-own-invite").toEqual(w.state.invite);
    expect(snap.landed, "a-reply-after-close-lands-nowhere").toEqual(w.state.landed);
    expect(snap.out, "every-request-is-answered-once").toEqual(w.state.out.length);
    expect(snap.acted, "each-renew-or-revoke-press-sends-at-most-once").toEqual(w.state.acted);
    expect(snap.person, "a-refused-act-reads-as-refused-never-done").toEqual(w.state.person);
    expect(snap.reads, "shares-are-read-again-only-after-a-change-the-host-took").toEqual(
      w.state.reads
    );
  },
});
