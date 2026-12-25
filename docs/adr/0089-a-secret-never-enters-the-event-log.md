---
status: accepted
---

# A secret never enters the event log

## Context

An agent mid-Turn sometimes needs a value only the user has, such as an auth key. Asking in chat
puts it in the model's context, the provider's logs and the transcript. T3 Code solves this with a
Secret Request (`pingdotgg/t3code@da8cc59`, MIT): a `request_secret` tool, a masked card, and an
owner-only file the agent's commands read.

Polaris's approvals already carry user answers, but `ApprovalResolved.decision` (with
`Answer.text`) is committed to `state.sqlite` forever and replayed to every Client. A secret sent
as an `Answer` would live on disk and in every feed.

## Decision

**A Secret Request is an approval of kind `"secret"`; its value travels on its own RPC and only a
valueless `Provided` decision is committed.**

- **Request.** A `request_secret` tool joins `notify` in the Polaris MCP tools every Claude and
  Codex session gets (not read-only sessions). Input: `label`, `reason`, optional `placeholder`,
  `timeoutMs` (default 10 min, at most 1 h), and `delivery` (only `"file"` for now; the field leaves
  room for refs Polaris's own tools resolve). It commits `ApprovalRequested` with kind `"secret"`,
  so Needs You, pushes, first-Client-wins and recovery come with it. The call blocks until an
  answer or the timeout; its description tells the agent to do the work that doesn't need the
  secret first.
- **Answer.** The Client sends `secret.provide{sessionId, requestId, value}` with the value as
  `Schema.Redacted`, like `voice.setKey` (ADR 0079). The Daemon writes the file, then commits
  `ApprovalResolved` with `Provided`, which has no value. Decline is the ordinary `Deny`.
- **Delivery.** The file is `~/.polaris/secrets/sessions/<session>/<random>`, `<session>` being
  the session id's bytes in hex so a Client-chosen id can't name a path outside the store: directory 0700,
  file 0600, written to a temp file and renamed. The tool returns its path and never the value. It
  is readable any number of times by that Agent Session's later Turns; a Fork asks again.
- **Lifetime.** Fixed 24 h, or until the Agent Session is archived or removed. One timer per live
  secret plus a sweep at startup: no polling, so an idle Daemon with no secrets never wakes.
- **Timeout, Stop, restart.** A timed-out request is withdrawn (`ApprovalWithdrawn`), the session
  returns to Working and the tool returns `timed_out`. The agent carries on with what it can and
  ends its Turn if it is blocked. Stop and restart withdraw it as for any approval. A value arriving
  after withdrawal is rejected and discarded.
- **Redaction.** Before an item is committed or streamed, the Daemon replaces the exact value of
  every live secret on the Host with `[secret]`; any agent running as the Daemon's user could
  read another session's file. The value is also found in the forms tools print it in (escaped,
  base64, hex, base32, folded, coloured, dumped or as a list of bytes), and so are the credentials
  inside a composite one: a connection URL's password, also when the URL has `jdbc:` before it,
  quotes around it or a variable's name in front, and a JSON key's secrets. Reversed or respelled
  text isn't: undoing arbitrary commands has no end. Approval text and Turn errors are redacted
  too. A streamed delta holds back the characters that may begin a secret until the next delta or
  the item's end settles them (ENG-1643).
- **Numbers.** One reader takes any run of numbers as bytes, whatever marks stand between them: hex,
  octal or decimal, one to eight bytes each, signed or not, in either byte order, with or without a
  dump's offsets (`od`, `hexdump`, `xxd -i`, `bytes.hex(":")`, a Buffer's JSON). It masks only where a
  secret's bytes, six or more, all follow one another. Outside its scope: binary and floating-point
  formats, one number wider than eight bytes, and lists with words between the numbers, such as
  several `od` formats or its `z` text column at once (ENG-1806).
- **An item's own fields.** Each field of an item is redacted on its own, so the ids that link items
  change only where they hold a secret themselves. In structured data only the numbers and
  numeric strings that spell a secret are replaced, not the others beside them (ENG-1806).
- **Running items.** A snapshot of a running item carries its text so far, so its end is held back
  as a delta's is, until a later snapshot or the finished item settles it. Fields that usually
  arrive whole (a tool's input, single words in a structured result, a title, a path, a patch) lose
  their end only when three or more characters of it start a secret, so a status or a block's type
  stays readable (ENG-1806).
- **The start-up sweep** follows no link and arms only what this store wrote: `index.json` in the
  store lists each secret file, by name and a salted digest of its content, and is saved before the
  file is. A file that isn't listed is left with a warning, a link or an expired secret is removed,
  and a listed file with other content is deleted. The first start without an index takes over the
  store's private files once. The index tells the store's files from others'; it isn't a defence
  against a process of the same user that rewrites the index too, which could as well rewrite the
  Daemon's own state (ENG-1643, ENG-1806).
- **A secret the user types.** A shell command the user types (`RunShellCommand`) that holds a
  live secret is recorded redacted, in the Turn's prompt and `shellCommand` as in its command
  item, and runs with the value as typed (decided 2026-12-23, ENG-1500). Retry of that Turn
  would start from the record and run the redacted text, so it is refused and asks the user to
  type the command again (decided 2026-12-24, ENG-1776). A command typed with a literal
  `[secret]` is refused too.
- **Failures and logs.** What the Daemon records when a session fails, a send is refused or a steer
  doesn't go in may quote the Harness, so it is redacted as it is recorded. The Daemon's log and its
  Self-Trace logs redact every line where they are written, not where they are logged (ENG-1775).
- **Questions.** A question's text and its options are recorded redacted, also for a decision Polaris
  asks for itself. An answer names an option by its label, so the Engine keeps the label the asker
  offered, in memory only, and puts it back when it passes the answer on. The recorded answer keeps
  the redacted label. Two labels that redact alike are numbered (`[secret]`, `[secret] (2)`) so a
  choice stays exact (ENG-1643, V-276).
- **Lessons.** An agent's Shared Memory lesson that holds a live secret is refused, not redacted:
  the owner's Approval would show `[secret]` where the saved lesson held the value (ENG-1643).
- **Clients.** The Desktop App and Mobile App answer. Extensions skip the kind. A push names only
  the label and opens the card; it has no quick action.

## Consequences

- The approvals spec gains the `Provided` decision and a timeout withdrawal; `polaris.qnt`, its
  README mapping and the model-based tests change with it.
- The value is plaintext on the Host's disk for up to 24 h. Any process running as the Daemon's
  user can read it; "this agent's commands" is a convention, not a sandbox.
- The Harness keeps its own transcript; if the agent prints the file, or the user types the value
  into a shell command the Harness then reads, Polaris can't redact that copy.
- Codex's MCP `tool_timeout_sec` for the Polaris server must exceed the 1 h maximum.
- The Live Activity's Needs You takeover can't offer Approve and Deny for a secret; it opens the
  card instead.

## Considered options

- **Reuse `Answer`.** Rejected: the value would be committed and replayed.
- **A separate Secret Request concept** with its own events and states. Rejected: it repeats
  every approval mechanism.
- **Environment variable.** Rejected: the environment is fixed when the Harness opens, and it
  leaks into every child process.
- **Return the value from the tool.** Rejected: it puts the secret in the model's context.
