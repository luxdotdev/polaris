/**
 * Account Settings' behaviour without the DOM: reads `GET /v1/account` latest-wins, runs each
 * row action once at a time through a keyed action store, and runs the passkey ceremonies.
 * `client.ts` wires it to the page; tests drive it against a fake or the real Account Server.
 */
import { createActionStore, createLatest } from "@polaris/view-state";
import { Match, Option } from "effect";
import { Outcome, perform, refusalText, signOutOthers } from "./actions.ts";
import { createBind } from "./bind.ts";
import { addPasskey, stepUp, type Authenticator, type Finished } from "./ceremony.ts";
import { decodeAccount, type Account } from "./model.ts";
import type { Fetch } from "./request.ts";
import { createRecovery } from "./recover.ts";
import { Page, stepUpPath } from "./route.ts";
import { Act, deviceRows, passkeyRows, signInRows } from "./rows.ts";
import { Event, initial, reduce, type State } from "./state.ts";
import { Ceremony } from "./view/solo.ts";

/** The control to focus after a repaint, by its `data-act` and `data-key`. */
export interface Focus {
  readonly act: string;
  readonly key: string;
}

export interface Shell {
  readonly fetch: Fetch;
  readonly authenticator: Authenticator;
  readonly page: Page;
  /** "Safari, macOS": what a passkey made here is called. */
  readonly deviceName: string;
  /** Leaves this page for `path` (a redirect the server or a ceremony gave). */
  readonly navigate: (path: string) => void;
  /** The state changed: repaint. */
  readonly changed: (focus?: Focus) => void;
  /** The recovery's waits; real time unless a test hands in its own. */
  readonly now?: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** The sidebar's Sign out: this browser's own sign-in. */
export const SIGN_OUT_HERE = "here";

interface Target {
  readonly act: Act;
  readonly button: string;
  readonly done: string;
}

const accountOf = (state: State) =>
  Match.valueTags(state.load, {
    Ready: ({ account }) => account,
    Loading: () => undefined,
    Failed: () => undefined,
    SignedOut: () => undefined,
  });

/** The act a key names in the account as last read. */
const targetOf = (account: Account, key: string): Target | undefined => {
  const clock = { now: new Date() };

  if (key === SIGN_OUT_HERE) {
    const here = account.signIns.find((signIn) => signIn.current);

    return here === undefined
      ? undefined
      : { act: Act.RevokeSignIn({ id: here.id }), button: "Sign out", done: "" };
  }

  const row = [...deviceRows(account, clock), ...passkeyRows(account, clock)].find(
    (candidate) => candidate.key === key
  );

  if (row !== undefined) return row;
  const signIn = signInRows(account, clock).find((candidate) => candidate.key === key);

  return signIn === undefined ? undefined : { ...signIn, button: "Sign out" };
};

const readAccount = async (fetch: Fetch): Promise<Event> => {
  try {
    const response = await fetch("/v1/account", {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });

    if (response.status === 401) return Event.SignedOut();
    const account = response.ok ? decodeAccount(await response.json()) : Option.none();

    return Option.match(account, {
      onNone: () => Event.LoadFailed(),
      onSome: (account) => Event.Loaded({ account }),
    });
  } catch {
    return Event.LoadFailed();
  }
};

const ceremonyOf = (finished: Finished, adding: boolean): Ceremony | undefined =>
  Match.valueTags(finished, {
    Done: () => undefined,
    SignedOut: () => Ceremony.Idle(),
    NoPasskey: () =>
      adding
        ? Ceremony.Failed({ reason: "This server didn't accept the passkey. Try again." })
        : Ceremony.NoPasskey(),
    Locked: () => Ceremony.Locked(),
    Failed: ({ reason }) => Ceremony.Failed({ reason }),
  });

export const createController = (shell: Shell) => {
  let state: State = initial;
  let ceremony: Ceremony = Ceremony.Idle();
  const reads = createLatest<"account">();

  const recovery = createRecovery({
    fetch: shell.fetch,
    authenticator: shell.authenticator,
    deviceName: shell.deviceName,
    now: shell.now ?? (() => new Date()),
    sleep: shell.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    changed: () => shell.changed({ act: "ceremony", key: "" }),
  });

  const bind = createBind(
    {
      fetch: shell.fetch,
      authenticator: shell.authenticator,
      changed: () => shell.changed({ act: "ceremony", key: "" }),
    },
    Page.$is("BindHost")(shell.page) ? shell.page.bindHost : ""
  );

  const actions = createActionStore<Outcome, string>({
    defect: () => "This server didn't answer. Try again.",
  });

  const dispatch = (event: Event, focus?: Focus) => {
    state = reduce(state, event);
    shell.changed(focus);
  };

  /** Signed out is final: replies still in flight, reads and row actions alike, are dropped. */
  const signedOut = () => {
    reads.clear();
    actions.clear();
    dispatch(Event.SignedOut());
  };

  /** An account read lands only while it is the newest one asked for. */
  const load = async () => {
    const event = await reads.run("account", () => readAccount(shell.fetch));

    if (Option.isNone(event)) return;

    if (Event.$is("SignedOut")(event.value)) return signedOut();
    dispatch(event.value);
    arrived();
  };

  /** On Add a passkey, a returning person goes on to Account Settings or their pending sign-in. */
  const arrived = () => {
    const account = accountOf(state);

    if (account === undefined || !Page.$is("AddPasskey")(shell.page)) return;
    const { resume, another } = shell.page;

    if (account.passkeys.length > 0 && !another)
      return shell.navigate(resume === null ? "/account/profile" : stepUpPath(resume));

    if (account.passkeys.length === 0 && account.hasBoundHost) {
      ceremony = Ceremony.Locked();
      shell.changed();
    }
  };

  const reload = () => {
    dispatch(Event.Reload());

    return load();
  };

  /** Runs one key's request once at a time; the reply counts only while the key is still kept. */
  const act = async (key: string, button: string, done: string, task: () => Promise<Outcome>) => {
    if (actions.get(key).value === "pending") return;
    dispatch(Event.Start({ key }));

    const settled = await actions.run(key, async () => {
      const outcome = await task();

      return Outcome.$is("Refused")(outcome)
        ? { ok: false, error: refusalText(button, outcome.reason) }
        : { ok: true, value: outcome };
    });

    if (Option.isNone(settled)) return;
    const result = settled.value;

    if (!result.ok) return dispatch(Event.Refused({ key, reason: result.error }));

    if (Outcome.$is("SignedOut")(result.value) || key === SIGN_OUT_HERE) return signedOut();
    dispatch(Event.Done({ key, notice: done }));
    await load();
  };

  const run = (key: string) => {
    if (key === "reload") return reload();

    if (key === "others")
      return act(key, "Sign out", "Every other sign-in is signed out.", () =>
        signOutOthers(shell.fetch)
      );

    const account = accountOf(state);
    const target = account === undefined ? undefined : targetOf(account, key);

    if (target === undefined) return Promise.resolve();

    return act(key, target.button, target.done, () =>
      perform(shell.fetch, shell.authenticator, target.act)
    );
  };

  const showCeremony = (finished: Finished, adding: boolean) => {
    ceremony = ceremonyOf(finished, adding) ?? ceremony;
    shell.changed({ act: "ceremony", key: "" });
  };

  const finish = (finished: Finished, adding: boolean) =>
    Match.valueTags(finished, {
      Done: ({ redirect }) => {
        if (redirect !== null) shell.navigate(redirect);
      },
      SignedOut: () => signedOut(),
      NoPasskey: () => showCeremony(finished, adding),
      Locked: () => showCeremony(finished, adding),
      Failed: () => showCeremony(finished, adding),
    });

  const runCeremony = async () => {
    if (Ceremony.$is("Waiting")(ceremony) || Ceremony.$is("Locked")(ceremony)) return;
    ceremony = Ceremony.Waiting();
    shell.changed();

    const finished = await Match.valueTags(shell.page, {
      AddPasskey: ({ resume }) =>
        addPasskey(shell.fetch, shell.authenticator, shell.deviceName, resume),
      StepUp: ({ resume }) => stepUp(shell.fetch, shell.authenticator, resume),
      Settings: () => Promise.resolve(undefined),
      Create: () => Promise.resolve(undefined),
      Recover: () => Promise.resolve(undefined),
      BindHost: () => Promise.resolve(undefined),
    });

    if (finished !== undefined) finish(finished, Page.$is("AddPasskey")(shell.page));
  };

  const start = () =>
    Match.valueTags(shell.page, {
      Settings: () => load(),
      AddPasskey: () => load(),
      StepUp: () => Promise.resolve(),
      Create: () => Promise.resolve(),
      Recover: () => load(),
      BindHost: () => Promise.all([load(), bind.load()]).then(() => undefined),
    });

  /** The recovery and binding pages' buttons, by their `data-act`. */
  const flow = (act: string) =>
    Match.value(act).pipe(
      Match.when("recover-start", () => recovery.begin()),
      Match.when("recover-add", () => recovery.add()),
      Match.when("recover-cancel", () => Promise.resolve(recovery.cancel())),
      Match.when("bind-approve", () => bind.approve()),
      Match.when("bind-decline", () => Promise.resolve(bind.decline())),
      Match.when("bind-retry", () => bind.load()),
      Match.orElse(() => Promise.resolve())
    );

  return {
    view: () => ({ state, ceremony, recovery: recovery.view(), bind: bind.view() }),
    start,
    run,
    flow,
    ask: (key: string) => dispatch(Event.Ask({ key }), { act: "cancel", key }),
    cancel: (key: string) => dispatch(Event.Cancel({ key }), { act: "ask", key }),
    runCeremony,
  };
};

export type Controller = ReturnType<typeof createController>;
