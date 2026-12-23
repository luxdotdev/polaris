import { describe, expect, test } from "bun:test";
import type { GitHubConfig } from "../config.ts";
import { Effect, Redacted } from "effect";
import {
  commitEmailChoices,
  defaultCommitEmail,
  gitHubUnavailable,
  noreplyEmail,
  readUser,
} from "./index.ts";

const github = (webUrl: string): GitHubConfig => ({
  clientId: "id",
  clientSecret: Redacted.make("secret"),
  webUrl,
  apiUrl: `${webUrl}/api`,
});

const person = { githubId: "583231", login: "octocat" };

test("noreply addresses follow the GitHub host, so Enterprise Server gets its own domain", () => {
  expect(noreplyEmail(github("https://github.com"), person)).toBe(
    "583231+octocat@users.noreply.github.com"
  );
  expect(noreplyEmail(github("https://git.corp.example"), person)).toBe(
    "583231+octocat@users.noreply.git.corp.example"
  );
});

test("commit addresses are the verified ones, primary first, then noreply; unverified never", () => {
  const emails = [
    { email: "b@example.com", primary: false, verified: true },
    { email: "x@example.com", primary: false, verified: false },
    { email: "a@example.com", primary: true, verified: true },
  ];

  expect(commitEmailChoices(github("https://github.com"), person, emails)).toEqual([
    "a@example.com",
    "b@example.com",
    "583231+octocat@users.noreply.github.com",
  ]);
  expect(defaultCommitEmail(github("https://github.com"), person, emails)).toBe("a@example.com");
});

test("an unverified primary falls back to noreply", () => {
  const emails = [{ email: "a@example.com", primary: true, verified: false }];
  expect(defaultCommitEmail(github("https://github.com"), person, emails)).toBe(
    "583231+octocat@users.noreply.github.com"
  );
});

describe("asking GitHub", () => {
  const octocat = { id: 583231, login: "octocat", name: null, avatar_url: "https://a.example/1" };

  const ask = (url: string) =>
    Effect.runPromise(
      readUser(github(url), "token").pipe(
        Effect.match({
          onSuccess: (user) => user.login,
          onFailure: (error) => (gitHubUnavailable(error) ? "unavailable" : "refused"),
        })
      )
    );

  /** What reading the person ends with, and how often it asked, when GitHub answers `statuses` in turn. */
  const asked = async (statuses: ReadonlyArray<number>) => {
    let requests = 0;

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        const status = statuses[requests++] ?? 200;

        return status === 200 ? Response.json(octocat) : new Response("no", { status });
      },
    });

    const outcome = await ask(`http://127.0.0.1:${server.port}`);
    await server.stop(true);

    return { outcome, requests };
  };

  test.concurrent.each([
    { statuses: [502], outcome: "octocat", requests: 2 },
    { statuses: [503, 500], outcome: "octocat", requests: 3 },
    { statuses: [502, 502, 502, 502], outcome: "unavailable", requests: 3 },
    { statuses: [401], outcome: "refused", requests: 1 },
    { statuses: [403], outcome: "refused", requests: 1 },
  ])("answers $statuses end as $outcome after $requests requests", async (expected) => {
    expect(await asked(expected.statuses)).toEqual({
      outcome: expected.outcome,
      requests: expected.requests,
    });
  });

  test.concurrent("a GitHub nothing listens for is unavailable", async () => {
    const closed = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const url = `http://127.0.0.1:${closed.port}`;
    await closed.stop(true);

    expect(await ask(url)).toBe("unavailable");
  });
});
