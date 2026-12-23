import { Effect, Match, Predicate, Schedule, Schema } from "effect";
import type { GitHubConfig } from "../config.ts";

/** The fields of GitHub's `GET /user` the Account Server keeps. */
export const GitHubUser = Schema.Struct({
  id: Schema.Number,
  login: Schema.String,
  name: Schema.NullOr(Schema.String),
  avatar_url: Schema.String,
});

export type GitHubUser = typeof GitHubUser.Type;

export const GitHubEmail = Schema.Struct({
  email: Schema.String,
  primary: Schema.Boolean,
  verified: Schema.Boolean,
});

export type GitHubEmail = typeof GitHubEmail.Type;

export class GitHubRequestFailed extends Schema.TaggedError<GitHubRequestFailed>()(
  "GitHubRequestFailed",
  {
    path: Schema.String,
    status: Schema.Number,
  }
) {}

/** GitHub never answered in full: no connection, a cut-off body, or silence past the timeout. */
export class GitHubUnreachable extends Schema.TaggedError<GitHubUnreachable>()(
  "GitHubUnreachable",
  { path: Schema.String, cause: Schema.Defect() }
) {}

/** True when GitHub failed to answer (a 5xx or no response), rather than refusing the request. */
export const gitHubUnavailable = Match.type<
  GitHubRequestFailed | GitHubUnreachable | Schema.SchemaError
>().pipe(
  Match.tag("GitHubUnreachable", () => true),
  Match.tag("GitHubRequestFailed", ({ status }) => status >= 500),
  Match.tag("SchemaError", () => false),
  Match.exhaustive
);

const ATTEMPT_TIMEOUT_MS = 10_000;

const RETRIES = 2;

/** One GET, asked again twice when GitHub is unavailable; it changes nothing there, so that's safe. */
const read = <A>(
  github: GitHubConfig,
  path: string,
  accessToken: string,
  schema: Schema.ConstraintDecoder<A>
) => {
  const unreachable = (cause: unknown) => new GitHubUnreachable({ path, cause });

  return Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(`${github.apiUrl}${path}`, {
          headers: {
            authorization: `Bearer ${accessToken}`,
            accept: "application/vnd.github+json",
            "user-agent": "polaris-accounts",
          },
          signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
        }),
      catch: unreachable,
    });

    if (!response.ok) return yield* new GitHubRequestFailed({ path, status: response.status });
    const body = yield* Effect.tryPromise({ try: () => response.json(), catch: unreachable });

    return yield* Schema.decodeUnknownEffect(schema)(body);
  }).pipe(
    Effect.retry({
      schedule: Schedule.exponential("200 millis"),
      times: RETRIES,
      while: gitHubUnavailable,
    })
  );
};

/** A GitHub account by login, or undefined when GitHub has none; the login may have moved on. */
export const fetchUserByLogin = (github: GitHubConfig, accessToken: string, login: string) =>
  Effect.runPromise(
    read(github, `/users/${encodeURIComponent(login)}`, accessToken, GitHubUser).pipe(
      Effect.catchIf(
        (error) => Predicate.isTagged(error, "GitHubRequestFailed") && error.status === 404,
        () => Effect.succeed(undefined)
      )
    )
  );

/** The person a token belongs to. */
export const readUser = (github: GitHubConfig, accessToken: string) =>
  read(github, "/user", accessToken, GitHubUser);

/** The person's addresses; needs the `user:email` scope. */
export const readEmails = (github: GitHubConfig, accessToken: string) =>
  read(github, "/user/emails", accessToken, Schema.Array(GitHubEmail));

export const fetchEmails = (github: GitHubConfig, accessToken: string) =>
  Effect.runPromise(readEmails(github, accessToken));

/** GitHub's private commit address for a person, `ID+login@users.noreply.<host>`. */
export const noreplyEmail = (
  github: GitHubConfig,
  user: { readonly githubId: string; readonly login: string }
) => `${user.githubId}+${user.login}@users.noreply.${new URL(github.webUrl).hostname}`;

/** The addresses a person may commit as: their verified GitHub addresses, primary first, then noreply. */
export const commitEmailChoices = (
  github: GitHubConfig,
  user: { readonly githubId: string; readonly login: string },
  emails: ReadonlyArray<GitHubEmail>
): ReadonlyArray<string> => {
  const verified = emails
    .filter((e) => e.verified)
    .toSorted((a, b) => Number(b.primary) - Number(a.primary))
    .map((e) => e.email);

  const noreply = noreplyEmail(github, user);

  return verified.includes(noreply) ? verified : [...verified, noreply];
};

/** The primary verified address, else the noreply one. */
export const defaultCommitEmail = (
  github: GitHubConfig,
  user: { readonly githubId: string; readonly login: string },
  emails: ReadonlyArray<GitHubEmail>
) => emails.find((e) => e.primary && e.verified)?.email ?? noreplyEmail(github, user);
