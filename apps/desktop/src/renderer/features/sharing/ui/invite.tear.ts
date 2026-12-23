/**
 * An Invite's Open and Decline under interleavings (14-8, ADR 0143): presses while a request is
 * out, replies in any order, the Host listing late, the user moving, and the wait running out.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { Result } from "../../../../shared/api.ts";
import type { InviteView } from "../../../../shared/sharingContract.ts";
import {
  acceptInvite,
  clearInvites,
  declineInvite,
  type InviteDeps,
  type InviteTarget,
  inviteKey,
  invites,
} from "./invite.ts";

type Kind = "accept" | "decline";

interface App {
  readonly invite: InviteView;
  /** The requests sent, in order, and the resolver of each still out. */
  readonly sent: Kind[];
  readonly out: Map<Kind, (ok: boolean) => void>;
  readonly opened: string[];
  listed: boolean;
  place: number;
  readonly watchers: Set<() => void>;
  timer: (() => void) | null;
  /** What `notify` said, in order. */
  readonly notes: string[];
}

type Act =
  | { readonly op: "open" }
  | { readonly op: "decline" }
  | { readonly op: "reply"; readonly kind: Kind; readonly ok: boolean }
  | { readonly op: "list" }
  | { readonly op: "move" }
  | { readonly op: "tick" };

interface Snap {
  readonly value: string;
  readonly sent: ReadonlyArray<Kind>;
  readonly opened: number;
  /** A watcher or the 15 s timer is still held. */
  readonly holding: boolean;
  readonly notes: number;
}

const TARGET: InviteTarget = { hostKey: "shared-octo", sessionId: "s9" };

let trial = 0;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const request =
  <T>(app: App, kind: Kind, value: T) =>
  () => {
    app.sent.push(kind);

    return new Promise<Result<T>>((resolve) => {
      app.out.set(kind, (ok) =>
        resolve(ok ? { ok: true, value } : { ok: false, error: { code: "Failed", message: "" } })
      );
    });
  };

const depsOf = (app: App): InviteDeps => ({
  accept: request(app, "accept", TARGET),
  decline: request(app, "decline", null),
  listed: () => app.listed,
  watch: (onChange) => {
    app.watchers.add(onChange);

    return () => app.watchers.delete(onChange);
  },
  place: () => String(app.place),
  open: (target) => app.opened.push(target.hostKey),
  after: (_ms, run) => {
    app.timer = run;

    return () => {
      if (app.timer === run) app.timer = null;
    };
  },
  notify: (text) => app.notes.push(text),
});

const notify = (app: App) => {
  for (const w of app.watchers) w();
};

const card = host<App, Act, null, Snap>({
  open: () => ({
    invite: {
      accountId: "a1",
      inviteId: `tear-invite-${++trial}`,
      owner: { login: "octocat", name: null, avatar: null },
      title: "Fix",
      hostName: "Vega Studio",
      role: "contributor",
      expiresAt: "2026-12-31T00:00:00Z",
      commitEmail: "hubot@example.com",
    },
    sent: [],
    out: new Map(),
    opened: [],
    listed: false,
    place: 0,
    watchers: new Set(),
    timer: null,
    notes: [],
  }),
  async act(app, a) {
    const deps = depsOf(app);

    if (a.op === "open") void acceptInvite(deps, app.invite);
    else if (a.op === "decline") void declineInvite(deps, app.invite);
    else if (a.op === "reply") {
      const resolve = app.out.get(a.kind);

      app.out.delete(a.kind);
      resolve?.(a.ok);
    } else if (a.op === "list") {
      app.listed = true;
      notify(app);
    } else if (a.op === "move") {
      app.place += 1;
      notify(app);
    } else app.timer?.();
    await settle();

    return null;
  },
  observe: (app) => ({
    value: String(invites.get(inviteKey(app.invite)).value),
    sent: [...app.sent],
    opened: app.opened.length,
    holding: app.watchers.size > 0 || app.timer !== null,
    notes: app.notes.filter((n) => n.includes("octocat")).length,
  }),
  close() {
    clearInvites();
  },
});

interface State {
  value: string;
  sent: Kind[];
  out: Kind[];
  listed: boolean;
  /** The user moved since pressing Open. */
  moved: boolean;
  opened: number;
  /** The "isn't connected yet" notes said. */
  notes: number;
}

const ready = (s: State) => s.value === "idle" || s.value === "failed";

/** Waiting: moving away ends it; otherwise it opens once the Host lists. */
const land = (s: State) => {
  if (s.value !== "waiting") return;

  if (s.moved) s.value = "left";
  else if (s.listed) {
    s.value = "opened";
    s.opened += 1;
  }
};

const press = (s: State, kind: Kind) => {
  if (!ready(s)) return;
  s.value = kind === "accept" ? "accepting" : "declining";
  s.sent.push(kind);
  s.out.push(kind);

  if (kind === "accept") s.moved = false;
};

const reply = (s: State, kind: Kind, ok: boolean) => {
  s.out = s.out.filter((k) => k !== kind);

  if (!ok) s.value = "failed";
  else if (kind === "decline") s.value = "declined";
  else {
    s.value = "waiting";
    land(s);
  }
};

export default test<Act, State, { card: typeof card }>({
  id: "share-invite-open",
  maxSteps: 10,
  hosts: { card },
  state: () => ({
    value: "idle",
    sent: [],
    out: [],
    listed: false,
    moved: false,
    opened: 0,
    notes: 0,
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "open" }, 3),
      choice<Act>({ op: "decline" }, 2),
      choice<Act>({ op: "move" }, 1),
      choice<Act>({ op: "tick" }, 1),
    ];

    if (!w.state.listed) out.push(choice<Act>({ op: "list" }, 2));

    for (const kind of w.state.out) {
      out.push(choice<Act>({ op: "reply", kind, ok: true }, 3));
      out.push(choice<Act>({ op: "reply", kind, ok: false }, 2));
    }

    return out;
  },
  act(w, a) {
    const s = w.state;

    if (a.op === "open") press(s, "accept");
    else if (a.op === "decline") press(s, "decline");
    else if (a.op === "reply") reply(s, a.kind, a.ok);
    else if (a.op === "list") {
      s.listed = true;
      land(s);
    } else if (a.op === "move") {
      s.moved = true;
      land(s);
    } else if (s.value === "waiting") {
      s.value = "unlisted";
      s.notes += 1;
    }

    w.hosts.card.send(a);
  },
  check(w) {
    const snap = w.snapshots.card;

    expect(snap.sent, "one-request-per-press-while-none-is-out").toEqual(w.state.sent);
    expect(snap.value, "the-card-follows-its-replies").toEqual(w.state.value);
    expect(snap.opened, "opens-once-and-only-where-open-was-pressed").toEqual(w.state.opened);
    expect(snap.holding, "holds-a-watcher-and-timer-only-while-waiting").toEqual(
      w.state.value === "waiting"
    );
    expect(snap.notes, "says-the-host-isnt-connected-once-the-wait-runs-out").toEqual(
      w.state.notes
    );
  },
});
