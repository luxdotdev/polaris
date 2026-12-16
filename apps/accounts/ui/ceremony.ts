/**
 * Passkey ceremonies against the Account Server: adding a passkey (after an assertion when the
 * Account already holds one) and the step-up a Web App sign-in asks for.
 */
import { Data, Option, Schema } from "effect";
import { send, type Body, type Fetch } from "./actions.ts";
import { refusalOf } from "./model.ts";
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
  Failed: { readonly reason: string };
}>;

export const Finished = Data.taggedEnum<Finished>();

class Stop extends Data.TaggedError("Stop")<{ readonly finished: Finished }> {}

const SERVER_REFUSED = "This server didn't accept the passkey. Try again.";

const refused = () => new Stop({ finished: Finished.Failed({ reason: SERVER_REFUSED }) });

const decodeCreation = Schema.decodeUnknownOption(CreationOptionsJSON);

const decodeRequest = Schema.decodeUnknownOption(RequestOptionsJSON);

const decodeRedirect = Schema.decodeUnknownOption(Schema.Struct({ redirect: Schema.String }));

/** The server's answer when it took the request, or a Stop that says how the ceremony ends. */
const ask = async (fetch: Fetch, path: string, body: Body) => {
  const response = await send(fetch, "POST", path, body);

  if (response.ok) return response;

  if (response.status === 401) throw new Stop({ finished: Finished.SignedOut() });
  const tag = await refusalOf(response);

  if (Option.isSome(tag) && tag.value === "PasskeyRequired")
    throw new Stop({ finished: Finished.NoPasskey() });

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

const assert = async (fetch: Fetch, authenticator: Authenticator, resume: string | null) => {
  const asked = await ask(
    fetch,
    "/v1/account/passkeys/assert-options",
    resume === null ? {} : { continue: resume }
  );

  const options = Option.getOrThrowWith(decodeRequest(await jsonOf(asked)), refused);
  const response = await viaBrowser(() => authenticator.get(requestOptionsOf(options)));

  return ask(fetch, "/v1/account/passkeys/assert", { response });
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

/** Adds a passkey; an Account that already holds one proves one first (PasskeyRequired). */
export const addPasskey = (fetch: Fetch, authenticator: Authenticator, name: string) =>
  settle(async () => {
    try {
      await register(fetch, authenticator, name);
    } catch (error) {
      if (!(error instanceof Stop) || !Finished.$is("NoPasskey")(error.finished)) throw error;
      await assert(fetch, authenticator, null);
      await register(fetch, authenticator, name);
    }

    return Finished.Done({ redirect: "/account/passkeys" });
  });

/** The step-up: prove a passkey, then go where the server says. */
export const stepUp = (fetch: Fetch, authenticator: Authenticator, resume: string) =>
  settle(async () => {
    const answer = decodeRedirect(await jsonOf(await assert(fetch, authenticator, resume)));

    return Option.match(answer, {
      onNone: () => Finished.Failed({ reason: SERVER_REFUSED }),
      onSome: ({ redirect }) => Finished.Done({ redirect }),
    });
  });
