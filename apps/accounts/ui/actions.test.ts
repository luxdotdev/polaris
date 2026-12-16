import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { Outcome, deviceNameOf, perform, signOutOthers, type Fetch } from "./actions.ts";
import { Finished, addPasskey, stepUp, type Authenticator } from "./ceremony.ts";
import { FAKE_OPTIONS, fakeApi, refusal, type Scenario } from "./fake.testing.ts";
import { decodeAccount } from "./model.ts";
import { Act, LAST_PASSKEY_KEPT } from "./rows.ts";
import type { AssertionParts, AttestationParts, CredentialParts } from "./webauthn.ts";

const fetchOf =
  (api: (request: Request) => Promise<Response>): Fetch =>
  (input, init) =>
    api(new Request(`https://auth.example${input}`, init));

const server = (scenario: Scenario = "full") => {
  const api = fakeApi(scenario);
  const fetch = fetchOf(api);

  const account = async () =>
    Option.getOrThrow(decodeAccount(await (await fetch("/v1/account")).json()));

  return { fetch, account };
};

const options = FAKE_OPTIONS;

const credential = (response: CredentialParts["response"]): CredentialParts => ({
  id: "cred",
  type: "public-key",
  rawId: new Uint8Array([1]).buffer,
  authenticatorAttachment: "platform",
  getClientExtensionResults: () => ({}),
  response,
});

const attestation: AttestationParts = {
  clientDataJSON: new Uint8Array([1]).buffer,
  attestationObject: new Uint8Array([2]).buffer,
  getTransports: () => ["internal"],
};

const assertion: AssertionParts = {
  clientDataJSON: new Uint8Array([1]).buffer,
  authenticatorData: new Uint8Array([3]).buffer,
  signature: new Uint8Array([4]).buffer,
  userHandle: null,
};

const authenticator: Authenticator = {
  create: async () => credential(attestation),
  get: async () => credential(assertion),
};

describe("row actions against the server", () => {
  test("revoking a browser removes it from the account", async () => {
    const { fetch, account } = server();

    expect(await perform(fetch, authenticator, Act.RevokeBrowser({ id: "br-firefox" }))).toEqual(
      Outcome.Done()
    );
    expect((await account()).browsers.map((b) => b.browserId)).toEqual(["br-safari"]);
  });

  test("signing out here ends both this browser's key and its sign-in, and the page is signed out", async () => {
    const { fetch, account } = server();

    expect(
      await perform(
        fetch,
        authenticator,
        Act.SignOutHere({ browserId: "br-safari", signInId: "si-safari" })
      )
    ).toEqual(Outcome.SignedOut());
    const after = await account();

    expect(after.browsers.some((b) => b.current)).toBe(false);
    expect(after.signIns.some((s) => s.current)).toBe(false);
  });

  test("something already gone counts as done; a 401 as signed out; anything else as refused", async () => {
    const gone =
      (tag: string): Fetch =>
      async () =>
        refusal(tag, 404);

    const out: Fetch = async () => refusal("Unauthorized", 401);

    expect(
      await perform(gone("BrowserNotFound"), authenticator, Act.RevokeBrowser({ id: "x" }))
    ).toEqual(Outcome.Done());
    expect(
      await perform(gone("SignInNotFound"), authenticator, Act.RevokeSignIn({ id: "x" }))
    ).toEqual(Outcome.Done());
    expect(await perform(out, authenticator, Act.RemovePasskey({ id: "x" }))).toEqual(
      Outcome.SignedOut()
    );
    expect(
      await perform(server("refusing").fetch, authenticator, Act.RevokeSignIn({ id: "si-desktop" }))
    ).toEqual(Outcome.Refused({ tag: "Unavailable", reason: null }));
  });

  test("removing a passkey proves one for that passkey first, then deletes it", async () => {
    const { fetch, account } = server();
    const seen: Array<string> = [];

    const watched: Fetch = async (path, init) => {
      seen.push(
        `${init?.method} ${path.split("/").pop()} ${await new Request("https://auth.example", init).text()}`
      );

      return fetch(path, init);
    };

    expect(await perform(watched, authenticator, Act.RemovePasskey({ id: "pk-yubikey" }))).toEqual(
      Outcome.Done()
    );
    expect(seen).toHaveLength(3);
    expect(seen[0]).toBe('POST assert-options {"removePasskey":"pk-yubikey"}');
    expect(seen[1]).toStartWith("POST assert {");
    expect(seen[2]).toBe("DELETE pk-yubikey ");
    expect((await account()).passkeys.map((p) => p.passkeyId)).toEqual(["pk-icloud"]);
  });

  test("the last passkey on an account with a bound host stays, and the refusal says to add one", async () => {
    const { fetch, account } = server("lone");

    expect(await perform(fetch, authenticator, Act.RemovePasskey({ id: "pk-icloud" }))).toEqual(
      Outcome.Refused({ tag: "LastPasskeyRequired", reason: LAST_PASSKEY_KEPT })
    );
    expect((await account()).passkeys).toHaveLength(1);
  });

  test("sign out everywhere else keeps only this browser's sign-in", async () => {
    const { fetch, account } = server();

    expect(await signOutOthers(fetch)).toEqual(Outcome.Done());
    expect((await account()).signIns.map((s) => s.id)).toEqual(["si-safari"]);
  });
});

test("a new passkey is named for the browser and system it was made in", () => {
  expect(
    deviceNameOf(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15"
    )
  ).toBe("Safari, macOS");
  expect(
    deviceNameOf("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0")
  ).toBe("Firefox, Linux");
  expect(
    deviceNameOf(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0"
    )
  ).toBe("Edge, Windows");
});

describe("passkey ceremonies", () => {
  /** A server that wants an assertion before a second passkey, as the README says. */
  const passkeyServer = (holdsOne: boolean) => {
    const seen: Array<string> = [];
    let asserted = !holdsOne;

    const fetch: Fetch = async (path) => {
      seen.push(path);

      if (path.endsWith("/register-options"))
        return asserted ? Response.json(options) : refusal("PasskeyRequired", 403);

      if (path.endsWith("/assert-options")) return Response.json(options);

      if (path.endsWith("/assert")) {
        asserted = true;

        return Response.json({ redirect: "https://app.example/back" });
      }

      if (path.endsWith("/register")) return Response.json({ passkeyId: "pk-new" });

      return new Response(null, { status: 404 });
    };

    return { fetch, seen };
  };

  test("adding a second passkey proves one first, then registers", async () => {
    const { fetch, seen } = passkeyServer(true);

    expect(await addPasskey(fetch, authenticator, "Safari, macOS", null)).toEqual(
      Finished.Done({ redirect: "/account/passkeys" })
    );
    expect(seen.map((path) => path.split("/").pop())).toEqual([
      "register-options",
      "assert-options",
      "assert",
      "register-options",
      "register",
    ]);
  });

  test("a cancelled passkey sheet says so and offers another try", async () => {
    const cancelled: Authenticator = {
      ...authenticator,
      create: async () => {
        throw new DOMException("no", "NotAllowedError");
      },
    };

    expect(await addPasskey(passkeyServer(false).fetch, cancelled, "x", null)).toEqual(
      Finished.Failed({
        reason: "The passkey step was cancelled or timed out. Try again when you're ready.",
      })
    );
  });

  test("the step-up goes where the server's answer says", async () => {
    expect(await stepUp(passkeyServer(false).fetch, authenticator, "opaque")).toEqual(
      Finished.Done({ redirect: "https://app.example/back" })
    );
  });

  test("a first passkey added for a pending sign-in goes back to that sign-in's passkey step", async () => {
    expect(await addPasskey(passkeyServer(false).fetch, authenticator, "x", "cont_1")).toEqual(
      Finished.Done({ redirect: "/account?continue=cont_1" })
    );
  });

  test("an account that had a bound host and lost every passkey is told it can't add one, not to try again", async () => {
    const none: Fetch = async () => refusal("PasskeyRequired", 403);

    expect(await addPasskey(none, authenticator, "x", null)).toEqual(Finished.Locked());
  });

  test("a step-up on an account without a passkey asks to add one", async () => {
    const none: Fetch = async () => refusal("PasskeyRequired", 403);

    expect(await stepUp(none, authenticator, "opaque")).toEqual(Finished.NoPasskey());
  });
});
