/**
 * The requests behind each row action and passkey ceremony, against `fetch` so tests can hand in
 * a fake server. Every mutation is a same-origin fetch, so the browser sends `Origin`.
 */
import { Data, Match, Option } from "effect";
import { approveRemoval, type Authenticator } from "./ceremony.ts";
import { refusalOf } from "./model.ts";
import { LAST_PASSKEY_KEPT, type Act } from "./rows.ts";
import { send, type Fetch } from "./request.ts";

export type { Fetch } from "./request.ts";

/** How a request ended, as the page tells it. */
export type Outcome = Data.TaggedEnum<{
  Done: Record<never, never>;
  SignedOut: Record<never, never>;
  /** `tag` is the server's error `_tag`; `reason` says it in words when the generic one won't do. */
  Refused: { readonly tag: string | null; readonly reason: string | null };
}>;

export const Outcome = Data.taggedEnum<Outcome>();

const GONE = new Set([
  "BrowserNotFound",
  "SignInNotFound",
  "SessionNotFound",
  "PasskeyNotFound",
  "NotFound",
]);

/** 2xx, or a 404 for something already gone, is done; 401 is signed out. */
export const outcomeOf = async (response: Response): Promise<Outcome> => {
  if (response.ok) return Outcome.Done();

  if (response.status === 401) return Outcome.SignedOut();
  const tag = Option.getOrNull(await refusalOf(response));

  if (response.status === 404 && tag !== null && GONE.has(tag)) return Outcome.Done();

  return Outcome.Refused({ tag, reason: tag === "LastPasskeyRequired" ? LAST_PASSKEY_KEPT : null });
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

    if (!Outcome.$is("Done")(browser)) return browser;
  }

  if (signInId === null) return Outcome.Done();

  const signedOut = await run(
    fetch,
    "DELETE",
    `/v1/account/sign-ins/${encodeURIComponent(signInId)}`
  );

  return Outcome.$is("Done")(signedOut) ? Outcome.SignedOut() : signedOut;
};

/** A removal proves a passkey for that passkey first, then deletes it within five minutes. */
const removePasskey = async (fetch: Fetch, authenticator: Authenticator, id: string) => {
  const approved = await approveRemoval(fetch, authenticator, id);

  return Match.valueTags(approved, {
    Done: () => run(fetch, "DELETE", `/v1/account/passkeys/${encodeURIComponent(id)}`),
    SignedOut: () => Promise.resolve(Outcome.SignedOut()),
    NoPasskey: () => Promise.resolve(Outcome.Done()),
    Locked: () => Promise.resolve(Outcome.Done()),
    Failed: ({ reason }) => Promise.resolve(Outcome.Refused({ tag: null, reason })),
  });
};

export const perform = (fetch: Fetch, authenticator: Authenticator, act: Act): Promise<Outcome> =>
  Match.valueTags(act, {
    RevokeSignIn: ({ id }) =>
      run(fetch, "DELETE", `/v1/account/sign-ins/${encodeURIComponent(id)}`),
    RevokeBrowser: ({ id }) =>
      run(fetch, "DELETE", `/v1/web-app/browsers/${encodeURIComponent(id)}`),
    RemovePasskey: ({ id }) => removePasskey(fetch, authenticator, id),
    SignOutHere: ({ browserId, signInId }) => signOutHere(fetch, browserId, signInId),
  });

export const signOutOthers = (fetch: Fetch) =>
  run(fetch, "POST", "/v1/account/sign-ins/sign-out-others");

/** The refusal a row shows: the outcome's own words, else by what it was doing. */
export const refusalText = (button: string, reason: string | null = null) =>
  reason ??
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
