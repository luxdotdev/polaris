import { expect } from "bun:test";
import { createHash } from "node:crypto";
import { PersonId, WebAppAccount } from "@polaris/protocol";
import { Schema } from "effect";
import { IDBFactory } from "fake-indexeddb";
import { NextRequest } from "next/server";
import {
  type Accounts,
  CookieJar,
  readJson,
  TEST_WEB_ORIGIN,
  TEST_WEB_SECRET,
} from "../../../accounts/src/testing/harness.ts";
import { fakeAuthenticator } from "../../../accounts/src/webApp/fakeAuthenticator.ts";
import { handle } from "../../server/handler.ts";
import { deviceStore } from "./device.ts";
import { tabLocks } from "./relayTab.testing.ts";
import { RendererStorage } from "./storage.testing.ts";
import { createWebAuth } from "./webAuth.ts";

const challenge = Schema.Struct({ challenge: Schema.String });

const location = (response: Response) =>
  Schema.decodeUnknownSync(Schema.NonEmptyString)(response.headers.get("location"));

/** Enroll before binding a Host, then perform a separate assertion for the Web App. */
export const enroll = async (accounts: Accounts, id: number) => {
  const login = `pilot${id}`;
  const person = { id, login, name: login, emails: [] };
  const { token, jar } = await accounts.signIn(person);

  const { personId } = await readJson(
    await accounts.call("GET", "/v1/me", { token }),
    Schema.Struct({ personId: PersonId })
  );

  const account = new WebAppAccount({ issuer: accounts.origin, personId, login, name: login });
  const key = fakeAuthenticator(accounts.origin);

  const post = (
    path: string,
    body: {
      response?: ReturnType<typeof key.register | typeof key.assert>;
      name?: string;
      continue?: string;
      bindHost?: string;
    } = {}
  ) =>
    accounts.call("POST", `/v1/account/passkeys/${path}`, {
      headers: { cookie: jar.header(), origin: accounts.origin },
      body,
    });

  const creation = await readJson(await post("register-options"), challenge);
  expect(
    (await post("register", { response: key.register(creation.challenge), name: "Laptop" })).status
  ).toBe(200);

  const signIn = async () => {
    const cookies = new CookieJar();

    const config = {
      issuer: accounts.origin,
      app: TEST_WEB_ORIGIN,
      secret: TEST_WEB_SECRET,
      fetch: accounts.request,
    };

    const visit = async (
      url: string,
      body?: Readonly<Record<string, string>>,
      generation?: string
    ) => {
      const response = await handle(
        config,
        new NextRequest(url, {
          headers: {
            cookie: cookies.header(),
            origin: config.app,
            ...(generation && { "x-polaris-session": generation }),
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          method: body === undefined ? "GET" : "POST",
          body: body === undefined ? null : JSON.stringify(body),
        })
      );

      cookies.keep(response);

      return response;
    };

    const loginResponse = await visit(`${config.app}/api/auth/login`);
    expect(loginResponse.status).toBe(303);
    accounts.github.signInAs(person);
    const { url } = await accounts.browse(location(loginResponse), jar);

    const continuation = Schema.decodeUnknownSync(Schema.NonEmptyString)(
      new URL(url).searchParams.get("continue")
    );

    const assertion = await readJson(
      await post("assert-options", { continue: continuation }),
      challenge
    );

    const { redirect } = await readJson(
      await post("assert", { response: key.assert(assertion.challenge) }),
      Schema.Struct({ redirect: Schema.String })
    );

    expect(location(await visit(redirect))).toBe(`${config.app}/`);

    const auth = createWebAuth(() => ({
      storage: { localStorage: new RendererStorage(), sessionStorage: new RendererStorage() },
      requestTabLock: tabLocks(),
      devices: deviceStore(new IDBFactory()),
      request: (path, body = {}, generation) =>
        visit(`${config.app}/api/auth/${path}`, body, generation),
      exclusive: (run) => run(),
      listen: () => () => {},
      broadcast: () => {},
    }));

    const opened = await auth.open(() => {
      throw new Error("unexpected sign-out");
    });

    if ("needs" in opened) throw new Error(`Web App needs ${opened.needs}`);
    expect(opened.account.handle).toBe(login);

    return opened;
  };

  const approveBinding = async (registration: string) => {
    const bindHost = createHash("sha256").update(registration).digest("hex");
    const assertion = await readJson(await post("assert-options", { bindHost }), challenge);
    expect((await post("assert", { response: key.assert(assertion.challenge) })).status).toBe(200);
  };

  const recover = async () => {
    const { code, options } = await readJson(
      await post("recovery-start"),
      Schema.Struct({ code: Schema.String, options: challenge })
    );

    const finish = () =>
      post("recover", {
        response: fakeAuthenticator(accounts.origin).register(options.challenge),
        name: "Recovered",
      });

    return { code, finish };
  };

  return { account, token, signIn, approveBinding, recover };
};
