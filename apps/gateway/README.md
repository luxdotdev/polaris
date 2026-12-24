# Polaris Gateway (`@polaris/gateway`)

The Polaris Gateway serves a small Remote catalog of the Polaris MCP to Remote Agents (cloud
agents that can't reach the user's machines) and reaches the user's Hosts through the Polaris
Relay ([ADR 0124](../../docs/adr/0124-the-polaris-gateway-reads-remote-agent-traffic.md); terms
are CONTEXT.md's). It ends TLS from the agent and Noise to the Host, so **it reads what passes
through it**; the relay still reads nothing. It decides nothing: the Host admits each call and
applies its own Grant.

It is a Bun + Effect service shipped as a container. Polaris Cloud's runs on Railway at
`https://mcp.polaris.lux.dev`; anyone can run their own.

**This README is the contract.** The gateway, the Daemon, the Account Server and the Desktop
App code against it; change it here first. The shared schemas are in
[`packages/protocol/src/remoteAgents.ts`](../../packages/protocol/src/remoteAgents.ts), named
below in `code`. The code is in `src/` (start at `server.ts`).

```
Remote Agent ──HTTPS, OAuth bearer──▶ Gateway ──WSS──▶ Relay ◀──WSS── Daemon (Host)
                                         └──── Noise IKhfs, RemoteAgentRpcs ─────┘
Account Server: issues the agent's token; the gateway and the Host each verify it. Off the data path.
```

## Who holds what

| Party | Holds | Decides |
|---|---|---|
| Account Server | People, OAuth clients, consents, refresh tokens, signing keys | Who a token speaks for. Nothing about a Host. |
| Gateway | The Host registry, one relay identity and Noise key per Host link, metadata logs | Which registered Host a call goes to. Never whether it is allowed. |
| Host (Daemon) | The pinned Account, the route's Grant and Permission Mode, the gateway's link keys | Everything: admission, the Grant, Approvals. |
| Desktop App with user access | The user's Account session, user access to the Host | Turns the route on and off, chooses the Grant. |

## The MCP endpoint

`POST {gateway}/mcp` is stateless JSON Streamable HTTP, as the Polaris MCP is on loopback:
one JSON-RPC request per POST, a JSON response, no session id, no SSE. `GET` and `DELETE`
answer 405. Bodies are at most 1 MiB. The gateway answers every call within 55 seconds.

The **resource identifier** is `{gateway}/mcp` (`GATEWAY_MCP_PATH`), e.g.
`https://mcp.polaris.lux.dev/mcp`. It is the `aud` of every token and what the Host pins.

- **Tokens.** `Authorization: Bearer <access token>`: an `at+jwt` from the Account Server
  ([apps/accounts](../accounts/README.md#mcp-oauth-for-remote-agents)). The gateway checks the
  signature against `{issuer}/api/auth/jwks` (cached; refetched on an unknown `kid`), `iss`,
  `aud` = its resource, `exp`, and that `scope` holds `agent`. It keeps no token and no
  session: the token rides along on every call to a Host, which checks it again.
- **Protected resource metadata (RFC 9728).** `GET /.well-known/oauth-protected-resource/mcp`
  and `GET /.well-known/oauth-protected-resource` answer:

  ```json
  {
    "resource": "https://mcp.polaris.lux.dev/mcp",
    "authorization_servers": ["https://auth.polaris.lux.dev"],
    "scopes_supported": ["agent"],
    "bearer_methods_supported": ["header"],
    "resource_name": "Polaris"
  }
  ```

- **No or bad token**: `401` with
  `WWW-Authenticate: Bearer scope="agent offline_access", resource_metadata="{gateway}/.well-known/oauth-protected-resource/mcp"`
  (plus `error="invalid_token"` first when one was sent). A token without the `agent` scope is
  `403` with `error="insufficient_scope"` and the same `scope`. If the issuer's keys can't be
  fetched at all, `503` with `Retry-After: 60`.
- **`offline_access` in the challenge** departs on purpose from MCP's authorization spec, which
  says a challenge SHOULD NOT ask for it. MCP SDK clients request exactly the challenge's scopes,
  so without it they get no refresh token and must sign in again every 15 minutes. Metadata's
  `scopes_supported` lists only `agent`, the scope a token must hold.
- **`initialize`** answers the server name `polaris`, the tools capability and these
  instructions: `Polaris runs coding agents on the user's own machines (hosts). Call hosts
  first; delegate hands work to one; session follows it and only reads. Only the user can
  approve what a session asks for.`
- **`tools/list`** is answered by the gateway alone from `REMOTE_CATALOG` and the input schemas
  below, so it works with every Host offline and is the same for every agent.
- **Rate.** 60 calls a minute per Remote Agent (person and client), burst 20; over it,
  `E-RATE`.

## The Remote catalog

Three tools. `hosts` is the gateway's; `delegate` and `session` run on the Host, in a new
**Remote binding** of the Polaris MCP (see [The Remote binding](#the-remote-binding)), and the
gateway passes their results on unchanged. Every result is at most 16,000 characters
(`REMOTE_TOOL_TEXT_MAX`) and ends in a `Next:` line. Names in results (hosts, Workspaces,
sessions) are what the next call takes.

Errors set MCP `isError: true`. The text holds every finding as `code: message` and a `Fix:`
line, then one `Next:` line naming who acts: `Next: apply the fix, then call again.`, or, when
only the user can (an offline Host, an account or Grant they must change, an approval, an
update), `Next: tell the user; call again after they have.` (`remoteErrorNext`).
`structuredContent` holds `{findings: [{code, message, fix}]}`. Text over 16,000 characters is
cut and ends `… <n> more characters cut to fit 16000. Call session for one session, or session
with file for one file.`

### `hosts`

Description, as served: *List the user's machines (hosts) that allow remote agents: whether
each is online, its workspaces, harnesses and models, and its agent sessions, yours first.
Call it first to get the names delegate and session take. Reads only.*

Annotations: `readOnlyHint: true`, `openWorldHint: true` (it reaches the user's machines).
Input: `{}` (`HostsInput`).

The gateway asks every Host the person registered for its summary (`remoteAgent.summary`) at
once, waits at most 5 seconds for each, and shows the rest as Offline. Needs `read`, which the
route always holds. Reading starts no Harness: without the `start` Grant the summary holds only
the Harnesses and Models the Host already knows, which is none just after its Daemon started.
No remote call runs a Harness's usage check (ENG-1290): Antigravity CLI and Muse Code, whose usage
command is also their sign-in check, are ready only once the user's own Client has asked.

```
2 hosts allow remote agents.

studio · online · Polaris 0.9.2
  Workspaces: polaris, site, dotfiles
  Harnesses: claude (default; opus, sonnet), codex (gpt-5.5)
  Your sessions:
    a1b2c3d4 · Fix the login redirect · polaris · Working for 12 min
    9f8e7d6c · Bump dependencies · site · Idle for 2 h
  Other sessions: 3 (1 needs the user)
    5c4d3e2f · Review the relay change · polaris · Needs You for 4 min
    …

rpi · offline · last online 2 h ago
  Ask the user to turn it on, or start Polaris there, to use it.

Next: delegate {host, workspace, prompt} starts work, or delegate {session, prompt} gives one of your sessions more; session {host, session} reads one.
```

- At most 20 sessions per Host (the caller's first, then by latest change), 50 Workspaces and
  20 Models per Harness; the text says how many were left out.
- A Host that answers but refuses the token is listed with the finding's message in place of
  its details (`studio · online · not available: …`).
- No Host registered: `No host allows remote agents yet. The user turns it on in the Polaris
  Desktop App: Settings › Remote Access › Remote agents.` (a result, not an error).
- `structuredContent`: `{hosts: [{name, online, lastSeenAt, summary}]}` with `summary` a
  `RemoteHostSummary` or null.

### `delegate`

Description, as served: *Hand coding work to one of the user's hosts and return at once
without waiting for it. With workspace, start a new agent session there; with session, send
more work (a new turn) to a session you started. Sessions you did not start are refused:
delegate a new one instead. Then call session with wait to follow it. The session runs with the
permissions the user chose for remote agents; it may stop to ask the user for approval, which
only they can give.*

Annotations: `readOnlyHint: false`, `destructiveHint: false`, `openWorldHint: true`. A new
session needs `start`; more work needs `turn`. Input (`DelegateInput`): exactly one of
`workspace` and `session`.

| Input | Bounds | Default | |
|---|---|---|---|
| `host` | a name `hosts` lists, case ignored | the only registered Host; with `session` and several Hosts, whichever online Host lists it | Required for a new session when the person has more than one. |
| `workspace` | 1–200 characters | none | A new session: a Workspace's name on that Host, case ignored. |
| `session` | 1–200 characters | none | More work: a session this Remote Agent started, named as `session` takes it. `prompt` becomes its next Turn. |
| `prompt` | 1–32,000 characters | required | A new session's first Turn, or the session's next. |
| `harness` | a kind `hosts` lists | the Host's default Harness | New sessions only. |
| `model` | a Model `hosts` lists under that Harness | the Harness's own | New sessions only. |
| `worktree` | boolean | `true` | New sessions only. A new Worktree on a branch the Host names; `false` works in the Workspace's own checkout. A Workspace that is not a git repository works in place and says so. |
| `requestId` | 1–64 of `A–Z a–z 0–9 _ -` | none | A retry with the same id never starts a second session or sends the Turn twice. |

The Host fills in everything else: the session id, the Permission Mode (the route's, see
[The Grant](#the-grant)), the effort, the branch and Worktree names. There is no input for
them.

```
Started a1b2c3d4 on studio: claude in polaris, on a new worktree (branch polaris/fix-login-a1b2). It is working.
Next: session {host: "studio", session: "a1b2c3d4", wait: 45} holds until it finishes or needs the user.
```

With `session`, the Turn is sent and the call answers at once:

```
Sent a1b2c3d4 on studio a new turn. It is working.
Next: session {host: "studio", session: "a1b2c3d4", wait: 45} holds until it finishes or needs the user.
```

More work for a session this Remote Agent did not start is refused in v1, and nothing is sent:

```
E-NOT-GRANTED: 5c4d3e2f was not started by you; only the user can send it a turn
Fix: Delegate a new session with workspace, or ask the user to send it.
Next: apply the fix, then call again.
```

An Approval for it needs a Turn-less Approval in the Agent Session machine (ENG-1192); until
then `structuredContent.pending` is always `false`.

`structuredContent`: `{host, session, pending}` with `session` a `RemoteSessionRef`
(`{name, title, workspace, harness, state, yours, since}`).

### `session`

Sessions fenced by private Shared Memory are not listed in `hosts` or available through `session` or `delegate {session, prompt}`. Owner access in Polaris is unchanged.

Description, as served: *Read an agent session on one of the user's hosts: its state, what it
changed (each file's +/- lines and a unified diff since it started, cut to fit) and the end of
its transcript. With file, one changed file's whole diff. With wait (up to 45 seconds) the call
holds until the session stops working. Reads only: delegate sends a session more work. You can
never answer an approval yourself.*

Annotations: `readOnlyHint: true`, `openWorldHint: true`. It never acts, so a Client need not
confirm each `wait` poll. Needs `read`. Input (`SessionToolInput`):

| Input | Bounds | Default | |
|---|---|---|---|
| `host` | a name `hosts` lists | the only registered Host; with several, whichever online Host has the session | |
| `session` | 1–200 characters | required | The name `delegate` or `hosts` gave: the session id, a unique prefix of 6 or more characters, or its exact title. |
| `wait` | integer 0–45 seconds | `0` | Holds until the session is no longer Starting or Working, or the time is up. |
| `file` | 1–1,000 characters | none | A path from the result's Changes list: that file's whole diff instead of the transcript and the session's diff. |

The first line is the state. Then what the session changed, the same diff Review shows for its
Turns: its first Turn's before-checkpoint to its last Turn's after-checkpoint, or the working
tree while a Turn runs (`git.diff`'s `Turns` spec). Each changed file's path and +/- lines (40
at most, then a count), then the transcript's tail, then the unified diff. A session whose
checkout or checkpoints are gone says `Changes: none to read: …`.

The transcript's tail is the newest 4 Turns as compact text (prompt, replies, commands, tool
calls, file changes), as `read_worker` renders them, within 14,000 characters; a command shows
its line, its exit code and its output's last 3 lines, each cut at 200 characters. The newest
Turn is kept first; an older one that doesn't fit is named and left out. A session with more
Turns ends with `Earlier turns (n) are not shown; the user reads them in Polaris.`

Everything fits in 16,000 characters. The file list always stays; when the diff and the
transcript don't both fit, the transcript is cut first, down to 3,000 characters, and the diff
takes the rest: whole files in order while they fit, then a notice naming the files left out
and the call that reads one: `session {session: "a1b2c3d4", file: "src/auth/session.ts"}
shows one file's whole diff.` With `file`, the result is the state line, that file's counts
and its diff (a diff longer than one result is cut, with how many lines were left out). A path
the session didn't change is `E-FILE-UNCHANGED`, whose fix lists the paths it did.

````
a1b2c3d4 on studio is Idle: it finished 40 s ago.

Changes since the session started: 2 files, +31 -4.
- src/auth/redirect.test.ts +24 -0, added
- src/auth/redirect.ts +7 -4

# Fix the login redirect · claude

## Turn 1 · completed · started 2026-12-05T18:33:52.058Z
Prompt: Fix the login redirect, and add a test for the expired-cookie case.
$ bun test (exit 0)
    … 212 earlier lines
    redirect.test.ts: expired cookie returns to /sign-in [2.10ms]
     14 pass
     0 fail
Assistant: Added `redirect.test.ts` › "expired cookie returns to /sign-in". All 14 tests pass.

Diff:
```diff
diff --git a/src/auth/redirect.test.ts b/src/auth/redirect.test.ts
new file mode 100644
--- /dev/null
+++ b/src/auth/redirect.test.ts
@@ -0,0 +1,24 @@
+test("expired cookie returns to /sign-in", async () => {
…
```
Next: delegate {session: "a1b2c3d4", prompt: "…"} sends it more work.
````

| State | First line | `Next:` |
|---|---|---|
| Starting, Working (wait ran out) | `a1b2c3d4 on studio is still Working after 45 s.` | Call `session` again with `wait: 45`. |
| Idle | `… is Idle: it finished 40 s ago.` | `delegate {session, prompt}` sends more work.* |
| **Needs You** | `a1b2c3d4 on studio needs the user: it is waiting for approval to run "bun install".` | `Only the user can answer, in the Polaris Desktop App or on their phone. You cannot approve it. Tell the user, then call session again with wait: 45.` |
| Failed | `… Failed: <the Harness's reason>.` | Tell the user; `delegate {session, prompt}` retries with new instructions.* |
| Limited | `… is at a usage limit until 14:00 UTC.` | Wait, or delegate with another harness. |
| In Terminal | `… is open in the user's terminal.` | Only the user can bring it back. |
| Dormant | `… is Dormant (idle 3 d); more work wakes it.` | `delegate {session, prompt}` wakes it.* |
| Archived | `… is archived.` | Read only; delegate new work. |

\* Only for a session this Remote Agent started, with `turn` granted. For any other, the
Dormant line has no `; more work wakes it`, and `Next:` is `Only the user can give it more work;
or delegate a new session.`

`session` with `reply` (its input before this contract) is refused by the gateway as
`E-INPUT: reply: session reads only; reply is not an input`, with the fix `Send more work with
delegate {session, prompt: "…"}.`, and nothing reaches the Host. See
[Mixed versions](#mixed-versions) for what a Host still takes from older gateways.

### Errors

Every error is `{code, message, fix}`. Messages below are shown with example names.

| Code | From | Message | Fix |
|---|---|---|---|
| `E-INPUT` | gateway, Host | The gateway: `wait: Expected a value between 0 and 45`, or a field the tool doesn't list: `prompt: not an input of session` (fix: `Leave it out; the tool's input schema lists every field.`). The Host: `Invalid input for delegate: prompt is missing; expected …` (each path, what it got, the shape expected; `describeInputError`) | The gateway: `Correct that field and call again.` The Host: each path's fix. |
| `E-HOST-NEEDED` | gateway | `You have 2 hosts: studio, rpi` | `Pass host with one of those names.` |
| `E-HOST-UNKNOWN` | gateway | `No host is called "studoi". Yours: studio, rpi` | `Pass one of those names, or call hosts.` |
| `E-HOST-OFFLINE` | gateway | `studio is offline, or remote agents were turned off there` | `Nothing was sent and nothing is queued. Tell the user to wake it or open Polaris there, then call again.` |
| `E-HOST-TIMEOUT` | gateway | `studio did not answer in 10 s` | A new session: `Call hosts: a session it started is listed under Your sessions. If none is, retry with the same requestId.` More work: `Call session {session: "a1b2c3d4"} to see whether the new turn arrived; if not, retry with the same requestId.` `session`: `Call again.` No handshake (nothing sent): `Nothing was sent. Call again.` |
| `E-HOST-OUTDATED` | gateway, Host | `studio runs Polaris 0.9.2, which has no <tool> tool` | `The user updates Polaris on that host.` |
| `E-NOT-ADMITTED` | Host | `studio does not accept this account for remote agents` (reason `person`, `issuer`, `audience`) | `The user turns remote agents on for that host from this account, in the Polaris Desktop App.` |
| `E-TOKEN` | Host | `studio could not check your sign-in` (reason `expired`, `signature`, `malformed`, `scope`, `issuer-unreachable`) | `The user signs in to Polaris again in this agent's connector settings.` |
| `E-NOT-GRANTED` | Host | `Remote agents may not start sessions on studio` (or `send turns`) | `The user changes what remote agents may do in Settings › Remote Access.` |
| `E-WORKSPACE-UNKNOWN` | Host | `studio has no workspace "polars". Close: polaris` | `Pass one of studio's workspaces; hosts lists them.` |
| `E-HARNESS-UNKNOWN` | Host | `studio has no harness "cluade". It has: claude, codex` | `Pass one of those, or leave harness out.` |
| `E-HARNESS-UNAVAILABLE` | Host | `codex is not signed in on studio` | `Use another harness, or ask the user to sign in on that host.` |
| `E-MODEL-UNKNOWN` | Host | `claude on studio has no model "opus-9". It has: opus, sonnet` | `Pass one of those, or leave model out.` |
| `E-SESSION-UNKNOWN` | gateway, Host | `No session matches "a1b2" on studio`; without `host`, each Host that didn't answer is named: `No session matches "a1b2" on rpi, studio; rpi did not answer (offline)` | `Pass a name hosts lists; a prefix needs 6 or more characters.`, and for each offline Host `If it is on rpi, ask the user to wake it.` |
| `E-AMBIGUOUS` | gateway, Host | `"fix" matches 2 sessions: a1b2c3d4 on studio, 77aa01bc on rpi` | `Pass the full name, and host.` |
| `E-SESSION-BUSY` | Host | `a1b2c3d4 is Working; the turn was not sent` | `Call session with wait: 45, then send it once it is Idle.` |
| `E-NEEDS-USER` | Host | `a1b2c3d4 is waiting for the user's approval; more work cannot answer it` | `Tell the user to answer in Polaris, then call again.` |
| `E-SESSION-CLOSED` | Host | `a1b2c3d4 is archived` (or `open in the user's terminal`) | `Delegate new work with workspace instead.` |
| `E-NOT-GRANTED` | Host | `5c4d3e2f was not started by you; only the user can send it a turn` | `Delegate a new session with workspace, or ask the user to send it.` |
| `E-SEND` | Host | `a1b2c3d4 on studio did not take the turn: <the Engine's reason>` | `Call session to see its state, then try again.` |
| `E-RATE` | gateway | `Over 60 calls a minute` | `Wait 20 s and call again.` |
| `E-GATEWAY` | gateway | `Polaris could not reach its relay` | `Call again in a minute.` |

An offline Host fails at once: the relay answers the gateway's first frame with `unreachable`,
and the gateway returns `E-HOST-OFFLINE` without waiting. Nothing is queued or retried, on the
gateway or the relay. The one retry is the relay socket itself: an upgrade the relay refuses as
too many or too fast (`429`) or full (`503`) is dialled again with backoff (250 ms doubling to
4 s, full jitter) for up to 15 s, or 5 s for `hosts`, before the call fails `E-GATEWAY`.

`session`, or `delegate` with `session`, without `host` when the person has several: the
gateway asks every Host for its summary (5 s) and forwards to the one that lists a matching
session; a session beyond a Host's 20 listed needs `host`.

### Idempotency

`delegate` acts once per `requestId`: the Host's command id is a hash of the
Remote Agent (issuer, person, client id), the tool, the key and the input, deduplicated for
good by the store's command receipts. Without one, an identical call from the same agent
within five minutes of one that was not rejected reuses it (`mcp/tools/idempotency.ts`). A
duplicate returns the current result. The gateway never retries a call itself.

## Gateway → Host

### The link

For each registered Host the gateway makes a **Host link**: its own relay identity (Ed25519,
so its own relay address) and Noise static key (X25519). The private halves are stored
encrypted under a KMS key and never leave the gateway; one link's keys open no other Host.

`KeyVault` (`src/keys/`) seals them. With AWS KMS it uses envelope encryption: each seal asks
`GenerateDataKey` for an AES-256 data key, encrypts with AES-256-GCM in the gateway, and stores
the KMS-encrypted data key beside the ciphertext. The link (issuer, person, Host) binds both
layers: its SHA-256 digest is the KMS `EncryptionContext` (`polaris:link`; CloudTrail logs it in
the clear) and the link itself is the AES associated data. Opening costs one `Decrypt`, and the
gateway caches opened data keys in memory (1,024), so reopening a link costs none. The sealed
blob's first byte says which vault sealed it: 1 a local key, 2 AWS KMS; a gateway given the other
kind of key says so instead of failing to decrypt.

- The gateway is a relay party with role `device` ([apps/relay](../relay/README.md)). The
  Daemon lists the link's relay address in `peers` while the route is on, beside its Linked
  Devices and Teammates. To the relay's routing the gateway is a phone like any other; with a
  gateway key its sockets also carry a gateway proof, which only changes their socket cap (see
  Running it).
- The gateway dials the relay the Host registered (`relayUrl`), proves the link's key, and
  starts the relay channel's hybrid handshake (`Noise_IKhfs_25519+MLKEM768_ChaChaPoly_BLAKE2b`,
  ADR 0127) as a Linked Device does, with the Host's Noise
  static key from the registry and an empty payload.
- **Hosts that predate the hybrid handshake.** The gateway deploys apart from Host releases, so
  for a transition it sends two inits together: the hybrid one (prologue `/3`) and the previous
  `Noise_IK_25519_ChaChaPoly_BLAKE2b` one (prologue `/2`, `src/links/classic.ts`), each with
  its own tag, and uses the session of whichever the Host answers. A Host refuses the one it
  doesn't speak without a reply. Nothing can be downgraded: a Host on the hybrid handshake
  never answers `/2`, so its sessions are hybrid whatever the network does; only a Host still
  on the old release gets a classical session, as it has today. `gateway.link` logs
  `handshake: hybrid | classical`; the `/2` init goes when no Host answers it any more (ENG-1242).
- The Daemon recognises the gateway by the link's Noise static key **and** the frame's source
  address, both stored when the route was turned on. That session is served `RemoteAgentRpcs`
  and nothing else: no `hello`, no feeds, no `dispatch`, none of `DaemonRpcs`.
- Inside it run ordinary `packages/protocol` frames carrying `effect/rpc` requests.
- The gateway opens a link on the first call for a Host and closes it after 5 minutes without
  one. `presence {online: false}` or a reconnect ends the session; the next call starts a new
  handshake. A Daemon turns nothing on for an idle link: no timer, no polling.
- **Timeouts.** `unreachable` for the handshake: `E-HOST-OFFLINE` at once. No handshake reply
  in 5 s, or no RPC answer in 10 s (`wait` seconds more for `session`): `E-HOST-TIMEOUT`, whose
  fix says how to check whether the call took effect (see Errors).
- A gateway runs as **one replica**: a newer socket proving a link's key replaces the older
  one (`4409`), so two replicas would cut each other's calls.
- The route does not need the Relay route for Linked Devices: the Daemon dials the relay while
  either is on, and lists only the peers of the routes that are.

### The RPC group

`RemoteAgentRpcs` (`remoteAgents.ts`). Every request carries the Remote Agent's access token
exactly as the gateway received it (`token`, redacted in logs and traces).

| RPC | Payload | Success | Error |
|---|---|---|---|
| `remoteAgent.summary` | `{token}` | `RemoteHostSummary`: version, tools, capabilities, grant, Workspaces, Harnesses with Models, sessions | `RemoteAgentRefused` |
| `remoteAgent.call` | `{token, tool, input}` | `RemoteToolResult`: `{text, isError, findings, session, pending}` | `RemoteAgentRefused` |

`tool` is a string and `input` is JSON, parsed on the Host by the Remote binding with
`DelegateInput` and `SessionToolInput`. An unknown tool or a bad input is a result with
findings (`E-HOST-OUTDATED`, `E-INPUT`), so a newer gateway and an older Host still give the
agent a fix. The gateway decodes the agent's arguments strictly (a field the tool doesn't list
is `E-INPUT`) and sends the Host the decoded input, never the raw arguments; the Host ignores
`host`. The agent's identity is **not** in the payload: the Host reads it from the token it
verified, so a gateway can't name another agent.

### Mixed versions

The gateway deploys on its own schedule and Hosts update when their users do, so either may be
older. `RemoteHostSummary.capabilities` names the contract changes a Host takes inside a tool;
a Host before them sends none.

| Gateway | Host | `delegate {session, prompt}` | `session {reply}` |
|---|---|---|---|
| new | new (`capabilities` has `delegate-session`) | Sent as `delegate` | `E-INPUT` at the gateway |
| new | old (no capability) | Sent as the legacy `session {session, reply: prompt, requestId}`; its result is the Host's read after the Turn | `E-INPUT` at the gateway |
| old | new | The old gateway requires `workspace`, so agents on it use `session {reply}` | The Host sends the Turn as `delegate {session}` would, then reads the session (`LegacySessionReplyInput`, deprecated) |

Before more work, the gateway reads the Host's summary (5 s; the session search already has it
when `host` is left out). A Host that doesn't answer fails as `hosts` would show it
(`E-HOST-OFFLINE`, `E-HOST-TIMEOUT`). The legacy paths go once every gateway and Host takes
`delegate {session}` (ENG-1241).

`RemoteAgentRefused {reason}` is admission failing before any tool runs. The gateway turns it
into a finding: `person`, `issuer`, `audience` → `E-NOT-ADMITTED`; `expired`, `signature`,
`malformed`, `scope`, `issuer-unreachable` → `E-TOKEN`; `route-off` → `E-HOST-OFFLINE`.

### Admission on the Host

The Host trusts neither the gateway nor the relay for who is calling. For every request:

1. **The session** is the gateway's (the link's Noise key and source address), and the route is
   on. Else the handshake is refused silently, or the request fails `route-off`.
2. **The token** is a JWT with header `typ: "at+jwt"`, `alg: "EdDSA"` and a `kid`
   (else `malformed`).
3. **Signature**: against the JWKS at `{pinned issuer}/api/auth/jwks`, fetched over TLS from
   the issuer pinned on this Host, never from a URL in the token. Cached; refetched on an
   unknown `kid`, at most once a minute. No key and no answer: `issuer-unreachable`.
4. **Claims** (`RemoteAgentTokenClaims`), with 30 s of clock skew:
   `iss` is the pinned issuer exactly (`issuer`); `aud` holds the pinned resource
   (`audience`); `sub` is the pinned person ID (`person`); `exp` is ahead and `nbf`/`iat` are
   not (`expired`); `scope` holds `agent` (`scope`); `azp` is not empty (`malformed`). A
   registration token fails here twice over: wrong `typ`, no `azp`, scope `hosts`.
5. **The Remote Agent** is `RemoteAgentIdentity {clientId: azp, name}`, with `name` the
   token's `client_name` cut to 100 characters, else `azp`'s host name. Two clients are two
   Remote Agents, whoever the person is. The name is for people; every decision uses
   `clientId`.
6. **The Grant** (below) decides the tool. The Engine commits with Actor
   `RemoteAgent {clientId, name}`, and a started session records Starter
   `RemoteAgent {clientId, name}`.

A verified token may be remembered by its SHA-256 until its `exp`, so a busy agent costs one
signature check per token. Steps 4 (`exp`) and 6 run on every request. The Host records each
agent's first and last use (`RemoteAgentRecord`) and nothing of what it sent.

### The Grant

`RemoteAgentGrant`: a subset of `read`, `start`, `turn`, chosen when the route is turned on
and changeable after (`remoteAgents.setGrant`). The default is all three
(`DEFAULT_REMOTE_AGENT_GRANT`). `setGrant` takes an optional `expected`, the Grant and Permission
Mode the Client last read: when the Host holds something else it writes nothing and answers with
what it holds. Without `expected`, as older Clients call it, the change is written as given.

| Grant | Allows | Without it |
|---|---|---|
| `read` | `hosts`' summary; `session` on **any** Agent Session of the Host: state and transcript tail | Always held; the route is off without it. |
| `start` | `delegate` with `workspace` | `E-NOT-GRANTED` |
| `turn` | `delegate` with `session`, to a session whose Starter is this same Remote Agent (same `clientId`) | `E-NOT-GRANTED` |

- More work for **any other** session (the user's, another Remote Agent's, an Extension's) is
  refused with `E-NOT-GRANTED` in v1. Holding it for an Approval, allow once only, waits on a
  Turn-less Approval in the Agent Session machine (ENG-1192).
- **Never grantable**: answering Approvals, secrets and Secret Requests, settings and Host
  Settings, Comments, voice, new authority (pairing, linking, Shares, routes), terminals,
  files, git. They stay user-only (ADR 0100, 0114); no tool reaches them.
- **Permission Mode.** A delegated session starts in the route's `permissionMode`, chosen by
  the user with the Grant; null is the Host's default for new sessions. No input sets it, and
  a Remote Agent can't change it later.
- **No cap.** Sessions a Remote Agent starts are not counted against a Starter limit
  (ADR 0124); sessions those sessions start are, under their own Starter chain (ADR 0119).
- **Starter.** `RemoteAgent {clientId, name}`, recorded at start and never changed. The
  Desktop App and Mobile App show `Started by <name>`, and the session reaches Needs You and
  the user's notifications as any other.

### The Remote binding

A new binding kind in `apps/daemon/src/mcp`: `Remote { agent: RemoteAgentIdentity }`. It is not
an `McpBinding` case and has no token in `mcp.sqlite` and no HTTP URL: it is built per request
from the verified access token and reaches the tools only through `remoteAgent.call`.

- Catalog: `delegate` and `session` only (`remoteAgent.summary` is the Host's part of `hosts`).
  None of the session, Constellation, Data, Traces, history or Developer Mode tools is on it.
- The tools sit on the existing services: `delegate` on `session.start`'s resolution
  (`mcp/sessions/startRpc.ts`) with the Actor and Starter above, and a `SendTurn` for more work
  (`remote/moreWork.ts`); `session` on `mcp/sessions/read.ts`'s transcript rendering and the
  session's own commits to wake a `wait` (as `wait_for_command` does, no polling).
- It rejects role and identity fields and unknown fields in the input, and names each failing
  path through `describeInputError` (`mcp/inputIssues.ts`), as the Polaris MCP does.
- Results follow `tools/README.md`: findings, the 16,000-character cap, `Next:` last.

## Turning the route on

The Desktop App does it, holding user access to the Host and the user's Account session. The
gateway never sees the Account session token: it would let a breached gateway act as the
person on the Account Server. It gets a 5-minute **registration token** instead.

```
Desktop App                Account Server            Gateway                 Daemon
 1 ── remoteAgents.status ───────────────────────────────────────────────────▶
   ◀── host {hostId, name, relayAddress, noiseKey, relayUrl} ─────────────────
 2 ── GET /v1/me ────────────▶  {personId, login, name}
 3 ── POST /v1/remote-agents/registration {resource} ─▶  {jwt}
 4 ── PUT /v1/hosts/{hostId} {name, relayAddress, noiseKey, relayUrl} ─▶
   ◀── {name, link {relayAddress, noiseKey}, resource, issuer} ──
 5 ── remoteAgents.enable {gatewayUrl, resource, account, grant, link, hostName, permissionMode} ─▶
   ◀── RemoteAgentRouteStatus {state: "on", …} ───────────────────────────────
```

1. `remoteAgents.status` (any token-less Client; it reads what `relayRoute.status` already
   shows) gives the Host's relay address, Noise static key, name and relay URL.
2. The Account names the person. The Desktop App shows what the route allows, that Polaris
   Cloud (or the named gateway) can read what Remote Agents send and receive, and the Grant
   and Permission Mode to choose.
3. The Account Server signs a registration token for the gateway's resource.
4. The gateway registers the Host and answers its end of the link.
5. `remoteAgents.enable` (user-only) pins the Account (`issuer`, `personId`), stores the
   resource, Grant, Permission Mode and link, fetches the issuer's JWKS, dials the relay if
   needed and lists the link's address. If it fails, the Desktop App deletes the registration.

The Desktop App refuses step 4's answer unless `issuer` is the Account's issuer and `resource`
is `{gatewayUrl}/mcp`.

**Off** is the reverse, Host first: `remoteAgents.disable` (user-only) closes the gateway's
session, unlists its address and forgets the link and the pinned Account, so every Remote
Agent is cut at once even with the gateway down. Then `DELETE /v1/hosts/{hostId}` with a fresh
registration token; if that fails the Desktop App retries later, and until then `hosts` shows
the Host as Offline.

`RemoteAgentRouteRpcs`, and each one's row in the exhaustive tables
(`REMOTE_AGENT_ROUTE_ACCESS`; capability `remote-agents`):

| RPC | Payload | User access | Extensions | Linked Devices |
|---|---|---|---|---|
| `remoteAgents.status` | none | `any` | `client` | `local` |
| `remoteAgents.enable` | `RemoteAgentRouteConfig` | `user` | `client` | `local` |
| `remoteAgents.disable` | none | `user` | `client` | `local` |
| `remoteAgents.setGrant` | `{grant, permissionMode, expected?}` | `user` | `client` | `local` |

All answer `RemoteAgentRouteStatus` and fail with `RemoteAgentRouteError {reason, message}` or
`Unsupported`. The group is not merged into `DaemonRpcDefinitions` yet: the Daemon change that
adds the handlers merges it and copies the rows.

## Revoking

| What the user does | Where | Takes effect |
|---|---|---|
| Turns the route off on a Host | Desktop App → `remoteAgents.disable` | At once, for every Remote Agent, on that Host. |
| Narrows the Grant or Permission Mode | Desktop App → `remoteAgents.setGrant` | From the next request. |
| Removes one Remote Agent | Desktop App → Account Server, `DELETE /v1/remote-agents/{agentId}` | On every Host within 15 minutes: its refresh tokens are gone, and its last access token lapses. |
| Signs out everywhere, or deletes the Account | Account Server | Within 15 minutes, as above. |
| Unregisters a Host | Desktop App → `DELETE /v1/hosts/{hostId}` | At once at the gateway; the Host keeps the route until it is turned off there. |

A JWT access token can't be recalled, so one agent is never cut faster than its token's 15
minutes; turning the route off is the immediate cut. Sessions a removed agent started keep
running and stay the user's.

## The Host registry API

JSON over HTTPS on the gateway. `Authorization: Bearer <registration token>`: an EdDSA JWT from
the gateway's issuer with header `typ: "polaris-registration+jwt"`, `aud` = the gateway's
resource, `scope: "hosts"`, valid 5 minutes (`GatewayRegistrationClaims`). The person is its
`sub`; every row belongs to one person at one issuer. An access token (`at+jwt`) is refused
here, as a registration token is refused on `/mcp` and by every Host.

| | Request | Response |
|---|---|---|
| `PUT /v1/hosts/{hostId}` | `{name, relayAddress, noiseKey, relayUrl?, rotate?}` | `{hostId, name, link: {relayAddress, noiseKey}, relayUrl, resource, issuer, registeredAt}` |
| `GET /v1/hosts` | | `[{hostId, name, relayAddress, relayUrl, registeredAt, lastSeenAt}]` |
| `DELETE /v1/hosts/{hostId}` | | 204; the link's keys are destroyed. Unknown ids are 204 too. |

- `hostId` is the Daemon's Host ID. `PUT` again updates the name, address, key and relay and
  answers the **same** link; `rotate: true` makes new link keys (then call
  `remoteAgents.enable` again with them).
- `name` matches `RemoteHostName` (1–40 of letters, digits, space, `.`, `_`, `-`) and is unique
  per person, case ignored: it is what agents pass as `host`.
- `relayUrl` absent or null means the gateway's default relay. A gateway dials only relays it
  was configured with (`POLARIS_GATEWAY_RELAY_URLS`); Polaris Cloud's dials Polaris Cloud's.
- `lastSeenAt` is when a link to that Host last completed a handshake; null until one did.
- Registering proves nothing about the Host: a row for a Host that never listed the link
  reaches nothing, and a Host admits only its pinned person.

Errors are JSON with a `_tag` and a `message` that says what to do:

| `_tag` | Status | When |
|---|---|---|
| `Unauthorized` | 401 | No token, a bad one, or an access token. |
| `InvalidHost` | 400 | A name, address, key or URL that doesn't match; `message` names the field. |
| `HostNameTaken` | 409 | Another of the person's Hosts has that name. |
| `RelayNotAllowed` | 400 | `relayUrl` is not one this gateway dials; `message` lists them. |
| `HostLimit` | 409 | The person already has 16 Hosts (`GATEWAY_MAX_HOSTS`). |
| `Unavailable` | 503 | The issuer's keys could not be fetched; try again in a minute. |

`GET /healthz` answers `ok`.

## What it stores and logs

The gateway reads prompts, replies and transcripts in memory while a call is in flight. It
**stores and logs metadata only**.

**Stored** (Postgres): per Host link, the person ID and issuer, the Host ID and name, the
Host's relay address, Noise public key and relay URL, the link's key pairs (private halves
KMS-encrypted), `registeredAt` and `lastSeenAt`. No tokens, no list of agents, nothing a tool
carried.

**Logged**, one JSON line each, kept 30 days:

| Line | Fields |
|---|---|
| `gateway.request` | a random request id, the JSON-RPC method, the tool, the person ID, the client id (`azp`), the Host ID, the outcome (`ok`, a finding's code, or an HTTP status), the duration, the `wait` asked for, request and response sizes in bytes, whether a `requestId` was sent |
| `gateway.link` | the Host ID, `opened`/`closed`, why (`idle`, `presence`, `replaced`, `error`), handshake duration and kind (`hybrid`, or `classical` for a Host that predates ADR 0127) |
| `gateway.registry` | the person ID, the Host ID, `registered`/`updated`/`rotated`/`deleted` |
| `gateway.start`, `gateway.refused {reason}` | |

Never logged or stored: prompts, replies, transcripts, tool inputs and results, findings'
messages, Workspace, session, Host and client display names, tokens, keys, relay addresses,
network addresses.

## Running it

| Variable | Required | |
|---|---|---|
| `POLARIS_GATEWAY_URL` | yes | The public origin; the resource is this plus `/mcp`. Polaris Cloud: `https://mcp.polaris.lux.dev`. |
| `POLARIS_GATEWAY_ISSUER` | yes | The one Account Server whose tokens it accepts, e.g. `https://auth.polaris.lux.dev`. |
| `POLARIS_GATEWAY_RELAY_URLS` | yes | Comma-separated relays it may dial; the first is the default. Polaris Cloud: `wss://relay.polaris.lux.dev/v1`. |
| `DATABASE_URL` | yes | Postgres for the registry. |
| `POLARIS_GATEWAY_KMS_KEY` | yes | The key that seals link keys. An AWS KMS key ARN or alias ARN (`arn:aws:kms:us-east-1:<account>:alias/polaris-gateway`): AWS KMS, in the ARN's region. Or, for self-hosting, 32 random bytes as base64 (`openssl rand -base64 32`): a local key. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | with a KMS ARN | The access key of the IAM principal below (Polaris Cloud: the `polaris-gateway` IAM user). `AWS_SESSION_TOKEN` too for temporary credentials. `AWS_REGION` is not read: the region comes from the ARN. |
| `AWS_ENDPOINT_URL_KMS` | no | Another KMS endpoint, e.g. a VPC endpoint; the tests point it at a fake KMS. |
| `POLARIS_GATEWAY_RELAY_KEY` | no | The gateway key every link socket proves to the relay, `ed25519:<base64url 32-byte seed>`: a secret, like the AWS key. Without it each link socket is an ordinary client, 32 to an address. |
| `PORT` | no | Default 8080. |

With a KMS ARN the gateway checks the key before it serves: `DescribeKey` (enabled, symmetric,
`ENCRYPT_DECRYPT`), then one `GenerateDataKey` and `Decrypt`. If any fails it stops with a
`KeyVaultError` naming the key and the action AWS refused. Each KMS request gives up after 5 s
(retried twice on a 5xx or 429), so a KMS that hangs fails startup, or a call that opens a
link's keys, with a `KeyVaultError` naming the endpoint and the action. The principal needs this policy on
that key and nothing else. This build calls three of the four; `kms:Encrypt` is unused today
but stays in the policy Polaris Cloud's key was set up with:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["kms:Encrypt", "kms:Decrypt", "kms:GenerateDataKey", "kms:DescribeKey"],
      "Resource": "arn:aws:kms:us-east-1:<account>:key/<key-id>"
    }
  ]
}
```

The `Resource` is the key ARN, not the alias ARN: IAM matches the key. Link keys sealed under
one key open only under it; changing `POLARIS_GATEWAY_KMS_KEY` to another key (or from a local
key to KMS) leaves existing links unopenable. Automatic rotation
of the KMS key is fine: KMS keeps the old key material for `Decrypt`.

Migrations in `drizzle/` run on every start (`MIGRATIONS_DIR` in the image). Build the image
from the repository root with `docker build -f apps/gateway/Dockerfile -t polaris-gateway .`;
run one replica, health-checked at `/healthz`. Polaris Cloud's Railway service keeps those
settings on the service, not in a file; [docs/deploy/gateway.md](../../docs/deploy/gateway.md)
is its deploy runbook.

TLS ends in front of the gateway (Railway's edge, or your proxy). Give the proxy an idle
timeout over 60 s for `session`'s `wait`. A self-hosted gateway's users give their Desktop App
its URL; their Account Server must name its resource (apps/accounts, `MCP_RESOURCES`).

The gateway holds one relay socket per active Host link and closes a link's socket after
**5 minutes** without a call for that Host. The relay caps sockets per network address at 32,
and a gateway's outbound addresses may be shared and may change (Polaris Cloud's do). So each
link socket proves the **gateway key** in its `auth`: a signature over that socket's challenge
nonce and the link's relay address ([apps/relay](../relay/README.md), Gateways; ADR 0126). The
link's own relay identity and Noise key are untouched. A relay that lists the key's public half
in `POLARIS_RELAY_GATEWAY_KEYS` counts those sockets against the key's cap,
`POLARIS_RELAY_MAX_CONNECTIONS_PER_GATEWAY` (1,024 by default), from any address: Host links
active within the last 5 minutes. The relay's other limits still apply, among them new sockets
per address (1/s, burst 20), so a burst of new links past 20 opens at about one a second.

Make a key with `bun apps/gateway/src/links/gatewayKey.ts`: it prints the secret for
`POLARIS_GATEWAY_RELAY_KEY` and the public key for the relay's `POLARIS_RELAY_GATEWAY_KEYS`. Both
carry their algorithm (`ed25519:`), so another (ML-DSA) can be added later without another
format change. To rotate, list the new public key beside the old on the relay, redeploy it, move
the gateway to the new secret, then drop the old public key.

## Tests

`bun run --cwd apps/gateway test`. The slow files need Postgres: Docker, or
`ACCOUNTS_TEST_DATABASE_URL` naming an admin URL (as apps/accounts). `gateway.slow.test.ts`
drives the gateway with the MCP SDK client over HTTP against a fake issuer, an in-process relay
and fake Hosts (`src/testing/`); `realStack.slow.test.ts` puts the real Account Server and the
real relay binary (built with cargo) in their place. `endToEnd.slow.test.ts` (ENG-1183) adds a
real Daemon (`launchDaemon` from `@polaris/sdk/testing`, a short `/tmp` POLARIS_HOME, the
scripted Harness): it turns the route on as the Desktop App does, then an MCP SDK client signs
in from the 401, calls `hosts`, `delegate`, `session` with `wait`, and `delegate` with `session`, and
`remoteAgents.disable` cuts it with `E-HOST-OFFLINE`.

`src/links/socket.slow.test.ts` dials link sockets with and without a gateway key against the
real relay binary, limited to one socket an address: with the key they all reach `ready` and the
relay logs them as gateway sockets; without it the second is refused.

`src/keys/vault.test.ts` runs the AWS KMS vault against a fake KMS at the HTTP boundary
(`src/keys/fakeKms.ts`: it checks SigV4 signatures and binds data keys to their context); CI
never calls AWS.

For a live check with claude.ai, `src/live/` runs the whole stack on one Mac behind temporary
cloudflared tunnels; the runbook is
[docs/research/remote-agents-live-check.md](../../docs/research/remote-agents-live-check.md).
