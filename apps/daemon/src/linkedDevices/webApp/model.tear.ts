import { Database } from "bun:sqlite";
import { choice, expect, host, test } from "@anomaly/tear/mbt";
import {
  PersonId,
  WebAppAccount,
  WebAppPasskey,
  WebAppStatementClaims,
  WebAppStatementRejected,
} from "@polaris/protocol";
import { RelayAddress } from "@polaris/protocol/relay";
import { Match } from "effect";
import { webAppStore } from "./store.ts";

const week = 7 * 86_400_000;

const start = Date.UTC(2026, 0, 1);

const keys = [1, 2, 3];

const noise = (key: number) => Buffer.alloc(32, key).toString("base64url");

const operations = [
  "connect",
  "return",
  "unlink",
  "advance",
  "feed",
  "ack",
  "disable",
  "rebind",
  "restart",
] as const;

type Action = { op: (typeof operations)[number]; key: number };

const actions = operations.flatMap((op) => keys.map((key) => choice({ op, key })));

const account = (login: string) =>
  new WebAppAccount({
    issuer: "https://accounts.test",
    personId: PersonId.make(login),
    login,
    name: login,
  });

const first = account("first");

const second = account("second");

const claims = (person: WebAppAccount, key: number, now: number, ceremony: number) =>
  new WebAppStatementClaims({
    iss: person.issuer,
    aud: person.issuer,
    sub: person.personId,
    iat: now / 1000,
    exp: now / 1000 + 900,
    auth_time: ceremony / 1000,
    amr: ["passkey"],
    deviceName: `browser-${key}`,
    cnf: {
      noiseKey: noise(key),
      relayAddress: RelayAddress.make(Buffer.alloc(16, key).toString("base64url")),
    },
  });

const passkey = (id: number) =>
  new WebAppPasskey({
    passkeyId: String(id),
    name: `passkey-${id}`,
    createdAt: new Date(start).toISOString(),
  });

const open = () => {
  const db = new Database(":memory:");
  let store = webAppStore(db);
  let now = start;
  let person = first;
  let rejection: string | null = null;
  const bind = () => store.bind({ account: person, id: crypto.randomUUID() }, now, "host");
  bind();

  const step = ({ op, key }: Action) => {
    rejection = null;

    switch (op) {
      case "connect":
      case "return": {
        const ceremony = op === "connect" ? now : now - 2 * week;
        const result = store.admit(person, claims(person, key, now, ceremony), now);

        if (result instanceof WebAppStatementRejected) rejection = result.reason;
        break;
      }

      case "unlink": {
        // A list or notification can still name an older admission of the same key.
        const existing = store.list(now).find((item) => item.noiseKey === noise(key));

        if (existing) store.unlink(existing.id, now);
        break;
      }

      case "advance":
        now += key * week;
        store.expire(now);
        break;
      case "feed":
        store.updatePasskeys(person, [passkey(key)], now);
        break;
      case "ack": {
        const [notice] = store.pending();

        if (notice) store.acknowledge(notice.id);
        break;
      }

      case "disable":
        store.bind(null, now, "host");
        bind();
        break;
      case "rebind":
        person = person === first ? second : first;
        bind();
        break;
      case "restart":
        store = webAppStore(db);
        break;
    }
  };

  const snapshot = () => ({
    listed: store.list(now).map((item) => item.noiseKey),
    blocked: keys.filter((key) => store.blocked(noise(key))),
    lifecycle: {
      account: store.current()?.account,
      rejection,
      active: store
        .active()
        .map((item) => item.noiseKey)
        .sort(),
      pending: store.pending().map((item) =>
        Match.value(item).pipe(
          Match.tagsExhaustive({
            BrowserAdmitted: ({ device }) => device.name,
            PasskeyAdded: ({ passkey }) => `+${passkey.passkeyId}`,
            PasskeyRemoved: ({ passkey }) => `-${passkey.passkeyId}`,
          })
        )
      ),
    },
  });

  return { step, snapshot, close: () => db.close() };
};

type App = ReturnType<typeof open>;

const sqlite = host<App, Action, void, ReturnType<App["snapshot"]>>({
  open,
  act: (app, action) => app.step(action),
  observe: (app) => app.snapshot(),
  close: (app) => app.close(),
});

// Count weeks independently of SQLite timestamps. Only explicit unlink blocks a key forever.
interface History {
  login: string;
  weeks: number;
  deadlines: Partial<Record<number, number>>;
  expired: Partial<Record<number, number>>;
  blocked: number[];
  previous: number | null;
  pending: string[];
  rejection: string | null;
}

const remove = (state: History, key: number) => {
  delete state.deadlines[key];
};

const admit = (state: History, key: number, ceremony: number) => {
  if (state.blocked.includes(key)) state.rejection = "unlinked";
  else if (ceremony <= (state.expired[key] ?? -Infinity)) state.rejection = "passkey-stale";
  else {
    if (state.deadlines[key] === undefined) state.pending.push(`browser-${key}`);
    state.deadlines[key] = state.weeks + 2;
  }
};

const advance = (state: History, weeks: number) => {
  state.weeks += weeks;

  for (const id of keys) {
    const deadline = state.deadlines[id];

    if (deadline === undefined || deadline > state.weeks) continue;
    state.expired[id] = deadline;
    remove(state, id);
  }
};

const update = (state: History, { op, key }: Action, listed: readonly string[]) => {
  state.rejection = null;

  switch (op) {
    case "connect":
      admit(state, key, state.weeks);
      break;
    case "return":
      admit(state, key, state.weeks - 2);
      break;
    case "unlink":
      if (listed.includes(noise(key)) && !state.blocked.includes(key)) {
        state.blocked.push(key);
        remove(state, key);
      }

      break;
    case "advance":
      advance(state, key);
      break;
    case "feed":
      if (key !== state.previous) {
        state.pending.push(`+${key}`);

        if (state.previous) state.pending.push(`-${state.previous}`);
        state.previous = key;
      }

      break;
    case "ack":
      state.pending.shift();
      break;
    case "disable":
    case "rebind":
      if (op === "rebind") state.login = state.login === "first" ? "second" : "first";
      state.deadlines = {};
      state.pending = state.pending.filter((notice) => notice.startsWith("browser-"));
      state.previous = null;
      break;
    case "restart":
      break;
  }
};

export default test<Action, History, { sqlite: typeof sqlite }>({
  id: "web-app-sqlite-lifecycle",
  maxSteps: 45,
  hosts: { sqlite },
  state: () => ({
    login: "first",
    weeks: 0,
    deadlines: {},
    expired: {},
    blocked: [],
    previous: null,
    pending: [],
    rejection: null,
  }),
  choices: () => actions,
  act(w, action) {
    update(w.state, action, w.snapshots.sqlite.listed);
    w.hosts.sqlite.send(action);
  },
  check({ state, snapshots }) {
    expect(snapshots.sqlite.blocked, "explicit-unlink-permanently-blocks-listed-keys").toEqual(
      [...state.blocked].sort((a, b) => a - b)
    );
    expect(snapshots.sqlite.lifecycle, "sqlite-matches-lifecycle-history").toEqual({
      account: account(state.login),
      rejection: state.rejection,
      active: keys
        .flatMap((key) => (state.deadlines[key] === undefined ? [] : [noise(key)]))
        .sort(),
      pending: [...state.pending],
    });
  },
});
