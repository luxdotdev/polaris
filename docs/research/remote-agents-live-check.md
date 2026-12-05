# Remote Agents: the live check with Claude's connector

[ENG-1183](https://linear.app/luxdev/issue/ENG-1183), 2026-12-05. A temporary rig for connecting
claude.ai's custom connector to Polaris without deploying anything. It runs the real Account
Server, the Polaris Gateway, the relay and a throwaway Daemon on this Mac, behind two cloudflared
quick tunnels. Everything stops with the rig.

```
claude.ai ──HTTPS──▶ trycloudflare ──▶ Gateway :local ──ws──▶ Relay 127.0.0.1 ◀── throwaway Daemon
          ──HTTPS──▶ trycloudflare ──▶ Account Server :local ──▶ GitHub (dev OAuth app)
Postgres: a throwaway cluster under /tmp/pl-live-*. Nothing on Railway or Polaris Cloud.
```

The Daemon is `apps/daemon/src/main.testing.ts` with a fresh short `/tmp` POLARIS_HOME and
file secrets (never the Keychain). It is never your running Daemon. Its one Workspace, `polaris`,
is a small scratch repository in the rig's directory, not this checkout: `src/redirect.ts` sends
a person back after sign-in, with an open-redirect bug (`//evil.example` passes), and
`src/redirect.test.ts`, whose one failing test is that bug. So "Fix the redirect" means
something.

The code is in `apps/gateway/src/live/`: `rig.ts` starts and stops it, `check.ts` is the MCP SDK
client check, `daemon.ts` the throwaway Daemon, `scratch.ts` the Workspace.

## Which Harness

`rig.ts start` takes `--harness scripted` (the default) or `--harness real`.

| Mode | The Daemon runs | Use it for | Costs |
|---|---|---|---|
| `scripted` | The scripted bench Harness (`POLARIS_BENCH_HARNESS=1`, in a `/tmp/pl-sdk-*` home): its text is timestamps padded with `x`, plus a `bun test` and a file change. | `check.ts` and any run that checks the route, sign-in, Grants and refusals. | Nothing. |
| `real` | The Host's installed Harnesses (Claude Code at least), in a `/tmp/pl-rig-*` home, using your own sign-ins as any Daemon does: Claude Code finds its login itself (`~/.claude`, `CLAUDE_CONFIG_DIR`, the Keychain). Polaris never reads or copies a key (ADR 0001, 0079). | Showing real transcripts in claude.ai: delegate "Fix the redirect" and watch a real fix. | **Your model usage**: every delegated or replied Turn is a real Turn on your plan or key. |

In real mode the Daemon's environment drops the caller's `POLARIS_*` and Claude Code session
variables (a rig started from inside an agent session still gets a clean Daemon), but keeps
`CLAUDE_CONFIG_DIR` and the `POLARIS_CLAUDE`/`POLARIS_CODEX`/`POLARIS_OPENCODE` binary overrides.
Sessions start with the Host's default permission mode, so a real Harness may stop for an
approval that only the Desktop App can answer; this rig has no Desktop App, so keep real-mode
prompts to reading and small edits, or expect `needs the user`. `rig.ts user-session` also starts a real Turn
in real mode.

## Needs

- `cloudflared` (`brew install cloudflared`); no Cloudflare account, quick tunnels only.
- Postgres 17's binaries at `/opt/homebrew/opt/postgresql@17/bin`, or `POLARIS_RIG_PG_BIN`.
- Cargo, for the relay binary (built once on first use).
- For claude.ai: a dev GitHub OAuth app (Settings → Developer settings → OAuth Apps). Not
  needed for `check.ts`, which uses the fake GitHub.

## Connecting claude.ai

1. Start the rig with the dev GitHub app's credentials. Keep the secret out of shell history
   and chat: an agent asks for it with `request_secret` and passes the file it returns.

   ```sh
   GITHUB_CLIENT_ID=<client id> GITHUB_CLIENT_SECRET_FILE=<file with the secret> \
     bun apps/gateway/src/live/rig.ts start
   ```

   Add `--harness real` to see real transcripts in claude.ai (it spends your model usage; see
   "Which Harness"). It prints the Account Server and gateway URLs (new ones every start), for example:

   ```
   Account Server (issuer): https://<words>.trycloudflare.com
   Gateway:                 https://<other-words>.trycloudflare.com
   Connector URL:           https://<other-words>.trycloudflare.com/mcp
   Set the dev GitHub OAuth app's callback URL to:
     https://<words>.trycloudflare.com/api/auth/callback/github
   ```

2. In the GitHub OAuth app, set **Homepage URL** to the Account Server URL and
   **Authorization callback URL** to the printed `/api/auth/callback/github` URL. Save.
3. The rig opens a browser at the Account Server's `/sign-in`: sign in with GitHub. This is the
   Desktop App's sign-in. The rig then turns Remote Agents on for the throwaway Host as the
   Desktop App does (the gateway README's "Turning the route on" steps 1 to 5: Host `studio`,
   Grant `read`, `start`, `turn`, the Account you signed in with pinned). It prints `Ready.`
4. In claude.ai: Settings → Connectors → Add custom connector. Name `Polaris (live rig)`, URL the
   **Connector URL**. Leave the OAuth client fields empty: Claude uses its Client ID Metadata
   Document. Connect: Claude opens the Account Server, which may send you through GitHub again,
   then shows the consent page naming Claude and the gateway's host. Allow.
5. Run the checks below in a claude.ai chat with the connector on.
6. Stop: Ctrl-C in the rig's terminal, or `bun apps/gateway/src/live/rig.ts stop`. Remove the
   connector in claude.ai (its URL is dead from now on) and, if you like, reset the GitHub app's
   callback.

Sign in with the same GitHub account in steps 3 and 4: the Host admits only the pinned Account,
and anyone else gets `E-NOT-ADMITTED`.

## The checks

| Check | Ask Claude | Expect |
|---|---|---|
| hosts | "List my Polaris hosts." | `studio`, online, Workspace `polaris`. |
| delegate | "Delegate 'Fix the redirect' to the polaris workspace, no worktree." | A session name, `yours: true`. |
| session wait | "Follow that session until it's done." | `… on studio is Idle`, the transcript with the prompt. The scripted Harness answers with filler text, a `bun test` and a file change; a real one with its own work on `src/redirect.ts`. |
| session reply | "Reply 'Also add a test' and wait." | A second Turn with that prompt, Idle again. |
| refusal | First run `bun apps/gateway/src/live/rig.ts user-session`, then: "List my hosts, and reply 'Do more' to the session that isn't mine." | `hosts` lists it with `yours: false`; the reply fails `E-NOT-GRANTED: … was not started by you; only the user can send it a turn`, and nothing is sent. |
| route off | Run `bun apps/gateway/src/live/rig.ts off`, then: "Reply 'One more' to my session." | `E-HOST-OFFLINE: studio is offline, or remote agents were turned off there`. |

`user-session` and `off` act as the Desktop App over the Daemon's socket. After `off`, restart
the rig to turn the route on again.

## The rig's own check (MCP SDK client, no person)

```sh
bun apps/gateway/src/live/rig.ts start --fake-github   # leave running
bun apps/gateway/src/live/check.ts                     # in another terminal
bun apps/gateway/src/live/rig.ts stop
```

With `--harness real` added to `start`, `check.ts` instead delegates one short read-only prompt
("In one sentence, what is the bug in src/redirect.ts? Don't change any files."), waits for it,
checks that the real answer is about the redirect, then turns the route off. It skips the reply
and the user's session to spend one Turn of usage.

With `--fake-github` the Account Server signs people in through the test suite's fake GitHub
(local, consents at once as `ada`), so `check.ts` signs in by itself. Everything else is the
real path through the public tunnel URLs: the gateway's 401 and RFC 9728 document, discovery,
the Account Server fetching the client's metadata document over the internet (served at
`{gateway}/rig/client.json`), consent, the code exchange, then `hosts`, `delegate`, `session`
with `wait` and `reply`, the refusal and off, as in the table above.

Run on 2026-12-05 on the Mac Studio: every check passed, and `stop` left no process, tunnel,
Postgres cluster or `/tmp/pl-live-*` directory behind.

```
pass  the gateway's 401 starts sign-in
pass  consent ends at the client's redirect with a code
pass  hosts lists studio online
pass  delegate starts a session
pass  session wait ends Idle with the prompt
pass  session reply sends a Turn
pass  hosts lists the user's session as not yours
pass  a reply to the user's session is refused
pass  route off cuts the agent with E-HOST-OFFLINE

All checks passed.
```

Run on 2026-12-05 with `--harness real` (Claude Code, the user's own login): the session's
transcript was Claude's real answer, and `stop` again left nothing behind.

```
pass  the gateway's 401 starts sign-in
pass  consent ends at the client's redirect with a code
pass  hosts lists studio online
pass  delegate starts a real session

af5a6612 on studio is Idle: it finished 0 s ago.

# Bug in src/redirect.ts · claude

## Turn 1 · completed · started 2026-12-05T19:05:27.414Z
Prompt: In one sentence, what is the bug in src/redirect.ts? Don't change any files.
Tool Read (completed)
Assistant: It's an open redirect: `next.startsWith("/")` also lets through protocol-relative URLs like `//evil.com` (and `/\evil.com`, which browsers treat the same way), so after sign-in the user can be sent to another site (`src/redirect.ts:6`).

pass  the real Harness answers about the redirect
pass  route off cuts the agent with E-HOST-OFFLINE

All checks passed.
```

## Limits

- **Quick tunnels change URL on every start**, so the GitHub app's callback and the claude.ai
  connector are redone each time. A named Cloudflare tunnel would keep them; it needs a
  Cloudflare account and DNS, which this rig avoids.
- **Real GitHub and claude.ai were not exercised by the agent run.** `check.ts` uses the fake
  GitHub and the SDK client; the first claude.ai run is the user's. What the OAuth spike left
  open for live Claude still applies ([remote-agents-oauth.md](remote-agents-oauth.md), "Not run
  against live Claude"): that hosted Claude picks CIMD here, its scopes, and the `iss` parameter.
- The relay is local (both ends are on this Mac), so the relay's public path is not part of this
  check; `endToEnd.slow.test.ts` and the relay's own suites cover it.
- One rig at a time: `start` refuses while `$TMPDIR/polaris-live-rig.json` exists.
- With `--fake-github` anyone who learns the Account Server's tunnel URL and can reach the
  fake GitHub's port could sign in as `ada`. They would reach only the scripted Harness in a
  throwaway repository, for the minutes the rig runs; use it for `check.ts` and stop it after.
- Postgres listens on 127.0.0.1 with a random password that only the rig holds.
