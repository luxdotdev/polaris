/**
 * Account Settings in the browser: reads `GET /v1/account`, runs row actions and passkey
 * ceremonies, and repaints `#app` from the state after each step.
 */
import { Match, Option } from "effect";
import { perform, refusalText, deviceNameOf, signOutOthers, type Outcome } from "./actions.ts";
import { addPasskey, stepUp, type Authenticator, type Finished } from "./ceremony.ts";
import { decodeAccount } from "./model.ts";
import { renderScreen } from "./render.ts";
import { pageOf, type Page } from "./route.ts";
import { Act, deviceRows, passkeyRows, signInRows } from "./rows.ts";
import { Event, initial, reduce, type State } from "./state.ts";
import { Ceremony } from "./view/solo.ts";
import type { CredentialParts } from "./webauthn.ts";

const app = document.getElementById("app");

const page: Page | undefined = pageOf(new URL(location.href));

const server = app?.dataset["server"] ?? "Polaris Cloud";

const fetcher = (input: string, init?: RequestInit) => fetch(input, init);

let state: State = initial;

let ceremony: Ceremony = Ceremony.Idle();

/** Repaints, keeping focus on the control with the same act and key when it survives. */
const paint = (focus?: { act: string; key: string }) => {
  if (app === null || page === undefined) return;
  const active = document.activeElement;

  const kept =
    focus ??
    (active instanceof HTMLElement && active.dataset["act"] !== undefined
      ? { act: active.dataset["act"], key: active.dataset["key"] ?? "" }
      : undefined);

  app.innerHTML = renderScreen({ page, server, clock: { now: new Date() }, state, ceremony }).text;

  if (kept === undefined) return;

  const target = app.querySelector<HTMLElement>(
    `[data-act="${CSS.escape(kept.act)}"][data-key="${CSS.escape(kept.key)}"]`
  );

  target?.focus();
};

const dispatch = (event: Event, focus?: { act: string; key: string }) => {
  state = reduce(state, event);
  paint(focus);
};

const load = async () => {
  try {
    const response = await fetcher("/v1/account", {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });

    if (response.status === 401) return dispatch(Event.SignedOut());
    const account = response.ok ? decodeAccount(await response.json()) : Option.none();

    dispatch(
      Option.match(account, {
        onNone: () => Event.LoadFailed(),
        onSome: (account) => Event.Loaded({ account }),
      })
    );
  } catch {
    dispatch(Event.LoadFailed());
  }
};

interface Target {
  readonly act: Act;
  readonly button: string;
  readonly done: string;
}

/** The act a row's key names in the account as last read. */
const targetOf = (key: string): Target | undefined =>
  Match.valueTags(state.load, {
    Ready: ({ account }) => {
      const clock = { now: new Date() };
      const rows = [...deviceRows(account, clock), ...passkeyRows(account, clock)];
      const row = rows.find((candidate) => candidate.key === key);

      if (row !== undefined) return row;
      const signIn = signInRows(account, clock).find((candidate) => candidate.key === key);

      return signIn === undefined ? undefined : { ...signIn, button: "Sign out" };
    },
    Loading: () => undefined,
    Failed: () => undefined,
    SignedOut: () => undefined,
  });

const settle = async (key: string, outcome: Outcome, done: string, button: string) => {
  if (outcome === "signed-out") return dispatch(Event.SignedOut());

  if (outcome === "refused") return dispatch(Event.Refused({ key, reason: refusalText(button) }));
  dispatch(Event.Done({ key, notice: done }));
  await load();
};

const guarded = async (run: () => Promise<Outcome>): Promise<Outcome> => {
  try {
    return await run();
  } catch {
    return "refused";
  }
};

const runKey = async (key: string) => {
  if (key === "reload") {
    dispatch(Event.Reload());

    return load();
  }

  if (key === "others") {
    dispatch(Event.Start({ key }));

    return settle(
      key,
      await guarded(() => signOutOthers(fetcher)),
      "Every other sign-in is signed out.",
      "Sign out"
    );
  }

  const target = targetOf(key);

  if (target === undefined) return;
  dispatch(Event.Start({ key }));
  await settle(key, await guarded(() => perform(fetcher, target.act)), target.done, target.button);
};

const signOutHere = async () => {
  const here = Match.valueTags(state.load, {
    Ready: ({ account }) => account.signIns.find((signIn) => signIn.current)?.id,
    Loading: () => undefined,
    Failed: () => undefined,
    SignedOut: () => undefined,
  });

  if (here === undefined) return;

  const outcome = await guarded(() => perform(fetcher, Act.RevokeSignIn({ id: here })));

  if (outcome !== "refused") dispatch(Event.SignedOut());
};

/** The parts of a public-key credential this page sends, or null for anything else. */
const partsOf = (credential: Credential | null): CredentialParts | null => {
  if (!(credential instanceof PublicKeyCredential)) return null;
  const { response } = credential;

  if (
    !(response instanceof AuthenticatorAttestationResponse) &&
    !(response instanceof AuthenticatorAssertionResponse)
  )
    return null;

  return {
    id: credential.id,
    type: credential.type,
    rawId: credential.rawId,
    authenticatorAttachment: credential.authenticatorAttachment,
    getClientExtensionResults: () => credential.getClientExtensionResults(),
    response,
  };
};

const authenticator: Authenticator = {
  create: async (options) => partsOf(await navigator.credentials.create(options)),
  get: async (options) => partsOf(await navigator.credentials.get(options)),
};

const finish = (finished: Finished, adding: boolean) =>
  Match.valueTags(finished, {
    Done: ({ redirect }) => {
      if (redirect !== null) location.assign(redirect);
    },
    SignedOut: () => dispatch(Event.SignedOut()),
    NoPasskey: () => {
      ceremony = adding
        ? Ceremony.Failed({ reason: "This server didn't accept the passkey. Try again." })
        : Ceremony.NoPasskey();
      paint();
    },
    Failed: ({ reason }) => {
      ceremony = Ceremony.Failed({ reason });
      paint({ act: "ceremony", key: "" });
    },
  });

const runCeremony = async () => {
  if (page === undefined || Ceremony.$is("Waiting")(ceremony)) return;
  ceremony = Ceremony.Waiting();
  paint();

  const finished = await Match.valueTags(page, {
    AddPasskey: () => addPasskey(fetcher, authenticator, deviceNameOf(navigator.userAgent)),
    StepUp: ({ resume }) => stepUp(fetcher, authenticator, resume),
    Settings: () => Promise.resolve(undefined),
    Create: () => Promise.resolve(undefined),
  });

  if (finished !== undefined)
    finish(
      finished,
      Match.valueTags(page, {
        AddPasskey: () => true,
        StepUp: () => false,
        Settings: () => false,
        Create: () => false,
      })
    );
};

const onClick = (event: MouseEvent) => {
  const button =
    event.target instanceof Element ? event.target.closest<HTMLElement>("[data-act]") : null;

  if (button === null) return;
  const key = button.dataset["key"] ?? "";

  Match.value(button.dataset["act"]).pipe(
    Match.when("ask", () => dispatch(Event.Ask({ key }), { act: "cancel", key })),
    Match.when("cancel", () => dispatch(Event.Cancel({ key }), { act: "ask", key })),
    Match.when("run", () => void runKey(key)),
    Match.when("sign-out", () => void signOutHere()),
    Match.when("ceremony", () => void runCeremony()),
    Match.orElse(() => undefined)
  );
};

app?.addEventListener("click", onClick);

if (page !== undefined) {
  Match.valueTags(page, {
    Settings: () => void load(),
    AddPasskey: () => void load(),
    StepUp: () => undefined,
    Create: () => undefined,
  });
}
