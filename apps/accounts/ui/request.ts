/** One same-origin request to the Account Server, so the browser sends `Origin` and the cookie. */
import type { CredentialJSON } from "./webauthn.ts";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const JSON_HEADERS = { "content-type": "application/json", accept: "application/json" };

/** What a ceremony sends: a step-up's `continue`, a removal's passkey, a credential and its name. */
export interface Body {
  readonly continue?: string;
  readonly response?: CredentialJSON;
  readonly name?: string;
  readonly removePasskey?: string;
  /** The hex SHA-256 of a Host's signed registration that this assertion approves. */
  readonly bindHost?: string;
  /** A recovery's registration challenge, to ask whether a Desktop App approved it. */
  readonly challenge?: string;
}

export const send = async (fetch: Fetch, method: string, path: string, body?: Body) => {
  const init: RequestInit = { method, credentials: "same-origin", headers: JSON_HEADERS };

  if (body !== undefined) init.body = JSON.stringify(body);

  return fetch(path, init);
};
