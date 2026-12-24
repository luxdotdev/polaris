import { expect } from "bun:test";
import { type Accounts, CookieJar, startAccounts } from "../testing/harness.ts";
import { postgresSuite } from "../testing/postgresTests.ts";
import { challengeOf } from "./index.ts";

const { beforeAll, afterAll, test } = postgresSuite();

const CALLBACK = "https://polaris.lux.dev/telemetry/sign-in/callback";

const person = { id: 101, login: "sample-person", name: "Sample Person", emails: [] };

const verifier = "dYExVfxLvt_mtt8uSBow8YrghSj1Sv52yF5lA4heE1Q";

let accounts: Accounts;

beforeAll(async () => {
  accounts = await startAccounts({ telemetryRedirect: CALLBACK });
  accounts.github.signInAs(person);
}, 60_000);

afterAll(() => accounts.stop());

const locationOf = (response: Response, base: string) => {
  expect(response.status).toBe(302);
  const location = response.headers.get("location");

  if (location === null) throw new Error("Expected a redirect");

  return new URL(location, base);
};

/** `/sign-in` as a device opens it; the state holds characters a link must carry intact. */
const signInUrl = () => {
  const url = new URL(`${accounts.origin}/sign-in`);
  url.searchParams.set("redirect_uri", CALLBACK);
  url.searchParams.set("state", "it's ~a*state&more");
  url.searchParams.set("code_challenge", challengeOf(verifier));
  url.searchParams.set("code_challenge_method", "S256");

  return url.toString();
};

const tryAgainLink = (page: string) => {
  const href = /<a href="([^"]+)">Try again<\/a>/.exec(page)?.[1];

  return href?.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
};

const begin = async () => {
  const browser = new CookieJar();

  const params = new URLSearchParams({
    redirect_uri: CALLBACK,
    state: "test-state",
    code_challenge: challengeOf(verifier),
    code_challenge_method: "S256",
  });

  const started = await fetch(`${accounts.origin}/sign-in?${params.toString()}`, {
    redirect: "manual",
  });

  browser.keep(started);
  const github = locationOf(started, accounts.origin);

  const signInAtGitHub = async () => {
    const callback = locationOf(await fetch(github, { redirect: "manual" }), accounts.origin);

    const signedIn = await fetch(callback, {
      redirect: "manual",
      headers: { cookie: browser.header() },
    });

    expect(locationOf(signedIn, accounts.origin).pathname).toBe("/sign-in/done");
    browser.keep(signedIn);
  };

  return { browser, signInAtGitHub };
};

const finish = (headers: Record<string, string>) =>
  fetch(`${accounts.origin}/sign-in/done`, { headers, redirect: "manual" });

const expectRefused = (response: Response) => {
  expect(response.status).toBe(400);
  expect(response.headers.get("location")).toBeNull();
};

test("completion refuses Authorization even when the correct browser session is present", async () => {
  const { browser, signInAtGitHub } = await begin();
  await signInAtGitHub();

  const cookie = browser.header();

  for (const authorization of ["Bearer not-a-session", "Basic Zml4dHVyZQ==", ""]) {
    expectRefused(await finish({ cookie, authorization }));
  }

  const back = locationOf(await finish({ cookie }), accounts.origin);
  expect(`${back.origin}${back.pathname}`).toBe(CALLBACK);
  expect(back.searchParams.get("state")).toBe("test-state");
  const code = back.searchParams.get("code");

  if (code === null) throw new Error("Expected an authorization code");
  expect((await accounts.exchange(code, verifier)).status).toBe(200);
});

test("a fresh browser session for the same person cannot finish a different GitHub round", async () => {
  const { browser, signInAtGitHub } = await begin();

  const nonceCookie = browser
    .header()
    .split("; ")
    .find((cookie) => cookie.startsWith("polaris_sign_in="));

  if (nonceCookie === undefined) throw new Error("Expected a pending sign-in cookie");

  const { jar: other } = await accounts.authorize(person);

  const otherSession = other
    .header()
    .split("; ")
    .filter((cookie) => !cookie.startsWith("polaris_sign_in="));

  const cookie = [nonceCookie, ...otherSession].join("; ");
  expectRefused(await finish({ cookie }));

  await signInAtGitHub();
  expectRefused(await finish({ cookie }));
  expect((await finish({ cookie: browser.header() })).status).toBe(302);
});

test("one 502 from GitHub doesn't stop a sign-in", async () => {
  accounts.github.failNext("/api/v3/user", [502]);
  const { url } = await accounts.browse(signInUrl(), new CookieJar());
  expect(url).toStartWith(`${CALLBACK}?code=`);
});

test("when GitHub stays down the page says so, and Try again finishes the same sign-in", async () => {
  const jar = new CookieJar();
  accounts.github.failNext("/api/v3/user/emails", [502, 502, 502]);
  const { response, url } = await accounts.browse(signInUrl(), jar);
  const page = await response.text();
  expect(new URL(url).pathname).toBe("/sign-in/failed");
  expect(response.status).toBe(502);
  expect(page).toContain("GitHub didn't answer");

  const again = tryAgainLink(page);
  expect(again).toBe(signInUrl());
  const back = new URL((await accounts.browse(again ?? "", jar)).url);
  expect(`${back.origin}${back.pathname}`).toBe(CALLBACK);
  expect(back.searchParams.get("state")).toBe("it's ~a*state&more");
  const exchanged = await accounts.exchange(back.searchParams.get("code") ?? "", verifier);
  expect(exchanged.status).toBe(200);
});

test.each([
  { path: "/api/v3/user", status: 403 },
  { path: "/api/v3/user/emails", status: 429 },
])(
  "a $status from $path says GitHub refused, and Try again finishes the sign-in",
  async (refusal) => {
    const jar = new CookieJar();
    accounts.github.failNext(refusal.path, [refusal.status]);
    const { response, url } = await accounts.browse(signInUrl(), jar);
    const page = await response.text();
    expect(new URL(url).pathname).toBe("/sign-in/failed");
    expect(response.status).toBe(502);
    expect(page).toContain("GitHub refused the request");

    const again = tryAgainLink(page);
    expect(again).toBe(signInUrl());
    expect((await accounts.browse(again ?? "", jar)).url).toStartWith(`${CALLBACK}?code=`);
  }
);

/** Where the failure page's Try again leads for `again`, or undefined without one. */
const retryFrom = async (again: string) => {
  const url = new URL(`${accounts.origin}/sign-in/failed`);
  url.searchParams.set("again", again);

  return tryAgainLink(await (await fetch(url)).text());
};

test.each([
  "https://evil.example/",
  "https://evil.example/sign-in",
  "//evil.example/sign-in",
  "/\\evil.example",
  "/.//evil.example",
  "javascript:0",
  "/oauth/sign-in?client_id=https://evil.example",
  "/oauth/consent?client_id=https://evil.example",
  "/api/auth/oauth2/authorize?client_id=https://evil.example",
  "/account",
])("the failure page never links to %s", async (again) => {
  expect(await retryFrom(again)).toBeUndefined();
});

test("Try again keeps the Web App's request, and drops a device code someone put in the link", async () => {
  const web = "/api/auth/oauth2/authorize?client_id=polaris-web-app&state=s";

  expect(await retryFrom(web)).toBe(accounts.origin + web);
  expect(await retryFrom("/device?user_code=ABCD-EFGH")).toBe(`${accounts.origin}/device`);
  expect(await retryFrom("/remote-agents")).toBe(`${accounts.origin}/remote-agents`);
  expect(await retryFrom("/account/sign-in")).toBe(`${accounts.origin}/account/sign-in`);
});
