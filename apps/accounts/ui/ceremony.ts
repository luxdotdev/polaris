/**
 * Passkey ceremonies against the Account Server: adding a passkey (after an assertion when the
 * Account already holds one), the step-up a Web App sign-in asks for, approving a Host's binding,
 * and the new passkey of a recovery.
 */
import { Data, Option, Schema } from "effect";
import { send, type Body, type Fetch } from "./request.ts";
import { refusalOf } from "./model.ts";
import { stepUpPath } from "./route.ts";
import {
  CreationOptionsJSON,
  RequestOptionsJSON,
  creationOptionsOf,
  credentialJSON,
  requestOptionsOf,
  type CredentialParts,
} from "./webauthn.ts";

export interface Authenticator {
  readonly create: (options: CredentialCreationOptions) => Promise<CredentialParts | null>;
  readonly get: (options: CredentialRequestOptions) => Promise<CredentialParts | null>;
}

export type Finished = Data.TaggedEnum<{
  /** Where to go next: the step-up's redirect, or none. */
  Done: { readonly redirect: string | null };
  SignedOut: Record<never, never>;
  NoPasskey: Record<never, never>;
  /** The Account has had a bound Host and holds no passkey: it can't add one on its own. */
  Locked: Record<never, never>;
  Failed: { readonly reason: string };
}>;

export const Finished = Data.taggedEnum<Finished>();

class Stop extends Data.TaggedError("Stop")<{ readonly finished: Finished }> {}

const SERVER_REFUSED = "This server didn't accept the passkey. Try again.";

const refused = () => new Stop({ finished: Finished.Failed({ reason: SERVER_REFUSED }) });

const decodeCreation = Schema.decodeUnknownOption(CreationOptionsJSON);

const decodeRequest = Schema.decodeUnknownOption(RequestOptionsJSON);

const decodeRedirect = Schema.decodeUnknownOption(Schema.Struct({ redirect: Schema.String }));

/** Refusals a ceremony words itself, by the server's error `_tag`. */
type Refusals = Readonly<Record<string, string>>;

/** The server's answer when it took the request, or a Stop that says how the ceremony ends. */
const ask = async (fetch: Fetch, path: string, body: Body, refusals: Refusals = {}) => {
  const response = await send(fetch, "POST", path, body);

  if (response.ok) return response;

  if (response.status === 401) throw new Stop({ finished: Finished.SignedOut() });
  const tag = Option.getOrNull(await refusalOf(response));

  if (tag === "PasskeyRequired") throw new Stop({ finished: Finished.NoPasskey() });
  const reason = tag === null ? undefined : refusals[tag];

  if (reason !== undefined) throw new Stop({ finished: Finished.Failed({ reason }) });

  throw refused();
};

const jsonOf = (response: Response) => response.json().catch(() => null);

/** A browser's refusal in words, by the DOMException's name; NotAllowedError is a cancel or a timeout. */
const browserRefusal = (name: string) => {
  if (name === "InvalidStateError") return "This device already holds a passkey for this account.";

  if (name === "NotAllowedError")
    return "The passkey step was cancelled or timed out. Try again when you're ready.";

  if (name === "SecurityError") return "This browser won't run a passkey step on this page.";

  return "Your browser couldn't finish the passkey step. Try again.";
};

const viaBrowser = async (step: () => Promise<CredentialParts | null>) => {
  let credential: CredentialParts | null;

  try {
    credential = await step();
  } catch (error) {
    const name = error instanceof DOMException ? error.name : "";

    throw new Stop({ finished: Finished.Failed({ reason: browserRefusal(name) }) });
  }

  if (credential === null)
    throw new Stop({ finished: Finished.Failed({ reason: browserRefusal("") }) });

  return credentialJSON(credential);
};

/** What an assertion is for: a sign-in's continuation, a removal, a binding, or one more passkey. */
type Purpose = Pick<Body, "continue" | "removePasskey" | "bindHost">;

const assert = async (
  fetch: Fetch,
  authenticator: Authenticator,
  purpose: Purpose,
  refusals: Refusals = {}
) => {
  const asked = await ask(fetch, "/v1/account/passkeys/assert-options", purpose, refusals);

  const options = Option.getOrThrowWith(decodeRequest(await jsonOf(asked)), refused);
  const response = await viaBrowser(() => authenticator.get(requestOptionsOf(options)));

  return ask(fetch, "/v1/account/passkeys/assert", { response }, refusals);
};

const register = async (fetch: Fetch, authenticator: Authenticator, name: string) => {
  const asked = await ask(fetch, "/v1/account/passkeys/register-options", {});
  const options = Option.getOrThrowWith(decodeCreation(await jsonOf(asked)), refused);
  const response = await viaBrowser(() => authenticator.create(creationOptionsOf(options)));

  await ask(fetch, "/v1/account/passkeys/register", { response, name });
};

const settle = async (ceremony: () => Promise<Finished>) => {
  try {
    return await ceremony();
  } catch (error) {
    if (error instanceof Stop) return error.finished;

    return Finished.Failed({ reason: "This server didn't answer. Try again." });
  }
};

/** Proves a passkey before a second one; with none to prove, the Account is locked out of adding. */
const approveAnother = async (fetch: Fetch, authenticator: Authenticator) => {
  try {
    await assert(fetch, authenticator, {});
  } catch (error) {
    if (error instanceof Stop && Finished.$is("NoPasskey")(error.finished))
      throw new Stop({ finished: Finished.Locked() });
    throw error;
  }
};

/**
 * Adds a passkey; an Account that already holds one proves one first (PasskeyRequired). With a
 * pending sign-in's continuation it goes back to that sign-in's passkey step, else to Passkeys.
 */
export const addPasskey = (
  fetch: Fetch,
  authenticator: Authenticator,
  name: string,
  resume: string | null
) =>
  settle(async () => {
    try {
      await register(fetch, authenticator, name);
    } catch (error) {
      if (!(error instanceof Stop) || !Finished.$is("NoPasskey")(error.finished)) throw error;
      await approveAnother(fetch, authenticator);
      await register(fetch, authenticator, name);
    }

    return Finished.Done({ redirect: resume === null ? "/account/passkeys" : stepUpPath(resume) });
  });

/** The assertion a passkey's removal needs, for that passkey alone (README, Account Settings API). */
export const approveRemoval = (fetch: Fetch, authenticator: Authenticator, passkeyId: string) =>
  settle(async () => {
    await assert(fetch, authenticator, { removePasskey: passkeyId });

    return Finished.Done({ redirect: null });
  });

/** The step-up: prove a passkey, then go where the server says. */
export const stepUp = (fetch: Fetch, authenticator: Authenticator, resume: string) =>
  settle(async () => {
    const answer = decodeRedirect(
      await jsonOf(await assert(fetch, authenticator, { continue: resume }))
    );

    return Option.match(answer, {
      onNone: () => Finished.Failed({ reason: SERVER_REFUSED }),
      onSome: ({ redirect }) => Finished.Done({ redirect }),
    });
  });

/** A binding request that expired, was approved already, or never was this Account's. */
export const BIND_GONE =
  "This request has expired or was already answered. In the Desktop App, turn Web App access on again.";

/** Approves one Host's binding: an assertion for exactly that signed registration. */
export const approveBind = (fetch: Fetch, authenticator: Authenticator, bindHost: string) =>
  settle(async () => {
    await assert(fetch, authenticator, { bindHost }, { InvalidRegistration: BIND_GONE });

    return Finished.Done({ redirect: null });
  });

/** Said when `/recover` refused the passkey: that spent the Desktop App's approval. */
export const RECOVERY_SPENT =
  "This server didn't accept the new passkey, and that used up the approval. Start a new recovery to try again.";

/**
 * A recovery's new passkey: the browser makes it from the options the recovery started with,
 * then `/recover` takes it. A refusal there spends the approval; a cancelled sheet doesn't.
 */
export const recoverPasskey = (
  fetch: Fetch,
  authenticator: Authenticator,
  name: string,
  options: CreationOptionsJSON
) =>
  settle(async () => {
    const response = await viaBrowser(() => authenticator.create(creationOptionsOf(options)));
    const sent = await send(fetch, "POST", "/v1/account/passkeys/recover", { response, name });

    if (sent.status === 401) return Finished.SignedOut();

    return sent.ok
      ? Finished.Done({ redirect: null })
      : Finished.Failed({ reason: RECOVERY_SPENT });
  });
