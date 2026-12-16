/**
 * The requests behind each row action and passkey ceremony, against `fetch` so tests can hand in
 * a fake server. Every mutation is a same-origin fetch, so the browser sends `Origin`.
 */
import { Match, Option } from "effect";
import { refusalOf } from "./model.ts";
import type { Act } from "./rows.ts";
import type { CredentialJSON } from "./webauthn.ts";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** How a request ended, as the page tells it. */
export type Outcome = "done" | "signed-out" | "refused";

const JSON_HEADERS = { "content-type": "application/json", accept: "application/json" };

/** What a ceremony sends: a step-up's `continue`, a passkey's response and its name. */
export interface Body {
  readonly continue?: string;
  readonly response?: CredentialJSON;
  readonly name?: string;
}

export const send = async (fetch: Fetch, method: string, path: string, body?: Body) => {
  const init: RequestInit = { method, credentials: "same-origin", headers: JSON_HEADERS };

  if (body !== undefined) init.body = JSON.stringify(body);

  return fetch(path, init);
};

const GONE = new Set(["BrowserNotFound", "SessionNotFound", "PasskeyNotFound", "NotFound"]);

/** 2xx, or a 404 for something already gone, is done; 401 is signed out. */
export const outcomeOf = async (response: Response): Promise<Outcome> => {
  if (response.ok) return "done";

  if (response.status === 401) return "signed-out";
  const tag = await refusalOf(response);

  return response.status === 404 && Option.isSome(tag) && GONE.has(tag.value) ? "done" : "refused";
};

const run = async (fetch: Fetch, method: string, path: string) =>
  outcomeOf(await send(fetch, method, path));

const signOutHere = async (fetch: Fetch, browserId: string | null, signInId: string | null) => {
  if (browserId !== null) {
    const browser = await run(
      fetch,
      "DELETE",
      `/v1/web-app/browsers/${encodeURIComponent(browserId)}`
    );

    if (browser !== "done") return browser;
  }

  if (signInId === null) return "done";

  const signedOut = await run(
    fetch,
    "DELETE",
    `/v1/account/sign-ins/${encodeURIComponent(signInId)}`
  );

  return signedOut === "done" ? "signed-out" : signedOut;
};

export const perform = (fetch: Fetch, act: Act): Promise<Outcome> =>
  Match.valueTags(act, {
    RevokeSignIn: ({ id }) =>
      run(fetch, "DELETE", `/v1/account/sign-ins/${encodeURIComponent(id)}`),
    RevokeBrowser: ({ id }) =>
      run(fetch, "DELETE", `/v1/web-app/browsers/${encodeURIComponent(id)}`),
    RemovePasskey: ({ id }) =>
      run(fetch, "DELETE", `/v1/account/passkeys/${encodeURIComponent(id)}`),
    SignOutHere: ({ browserId, signInId }) => signOutHere(fetch, browserId, signInId),
  });

export const signOutOthers = (fetch: Fetch) =>
  run(fetch, "POST", "/v1/account/sign-ins/sign-out-others");

/** The refusal a row shows, by what it was doing. */
export const refusalText = (button: string) =>
  Match.value(button).pipe(
    Match.when("Revoke", () => "Couldn't revoke it. Nothing changed; try again."),
    Match.when("Remove", () => "Couldn't remove it. Nothing changed; try again."),
    Match.orElse(() => "Couldn't sign out. Nothing changed; try again.")
  );

const BROWSERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/Edg\//, "Edge"],
  [/Firefox\//, "Firefox"],
  [/Chrome\//, "Chrome"],
  [/Safari\//, "Safari"],
];

const SYSTEMS: ReadonlyArray<readonly [RegExp, string]> = [
  [/iPhone|iPad/, "iOS"],
  [/Mac OS X/, "macOS"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/Linux/, "Linux"],
];

const firstMatch = (table: ReadonlyArray<readonly [RegExp, string]>, text: string) =>
  table.find(([pattern]) => pattern.test(text))?.[1];

/** "Safari, macOS" from a user agent, for naming a new passkey. */
export const deviceNameOf = (userAgent: string) => {
  const browser = firstMatch(BROWSERS, userAgent) ?? "Browser";
  const os = firstMatch(SYSTEMS, userAgent);

  return os === undefined ? browser : `${browser}, ${os}`;
};
