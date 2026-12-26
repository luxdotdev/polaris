---
status: proposed (ENG-1806, ENG-1835, ENG-1845)
---

# The redactor's rules promise a form, not every secret

## Context

Polaris hides credentials in two ways. A value it was given, through a Secret Request or a provider
key, is a **known secret**: ADR 0089 replaces it wherever it appears, whatever stands around it. All
other text (telemetry, commands, Send Logs, database cells) goes through the **heuristic redactor**
(`packages/client/src/redact`), which has only the text to go by.

Some texts read the same with a credential and without one. `password reset` is an instruction and
could be a password. Each rule for such a text either hides ordinary words or shows a value now and
then, so without a written scope every such case looked like an open flaw.

## Decision

**The redactor hides a credential that the text itself identifies**, by one of these:

- **a name**: a key, flag, header, column, element or call that names a credential, with its value. In
  a URL's path the `=` may be percent-encoded up to nine times, as in `/token%253Dx/`, and in an
  `https:` URL a short word after it counts too. In a query or a path the value may stand in quotes
  (`?password='x'`, `/Users(password='x')`), also after another quoted value of the same URL. A
  query's value may be encoded JSON, also `{"name":"password","value":"x"}` or with a key written with
  `\u0070`. `key` is such a name after `api`, `access`, `secret`, `private` or `auth` and a blank
  (`api key: x`);
- **a name that also means something else, with a value of its own shape**: `pin` with 4 to 8 digits, and
  `seed`, `salt`, `sas` and `bearer` with a random-looking word, after `:` or `=`, in quotes or not, in
  text and in a URL. A sentence's full stop may follow the value. A trace attribute and a field of a Send
  Log's body are judged by the same names;
- **a vendor's shape**: a documented prefix and a body of the vendor's length or, for a prefix that
  could start an ordinary name, a body with digits and both cases. It counts before a `/`, and alone in
  a URL's path, query or fragment, with its `=` padding;
- **a grammar**: a login in a URL or before a host, or an argument whose place makes it a password
  (`htpasswd -b`, `rclone config`, `net use`, netrc, and Redis's `AUTH` alone on its line, after its
  prompt or after `redis-cli`, with a word of at least 6 characters, a letter and a digit among them). A
  URL inside another one's query or path counts, as it is or percent-encoded once or twice, also with a
  user alone or an empty password. Its login ends at the last `@` before its host;
- **an Oracle login**, `user/password@service`: after `sqlplus`, `sqlldr`, `expdp`, `impdp` and `rman`, past
  their options and other arguments, and for each of `target` and `catalog`; after `CONNECT` or a
  driver's "connecting as"; in a JDBC URL; and alone before `@//host`, `@host:port/service` or a
  `(DESCRIPTION=…)`. The host may be an IPv6 address in brackets. In quotes, around the password or the
  whole login (`"user/password@service as sysdba"`), the password goes on to the last `@` before its
  service, blanks included;
- **a random-looking word right after a credential's name**: 12 to 256 letters, digits, `-` and `_`,
  with a digit and both cases, alone or in quotes, escaped or not, or in brackets. Between the two stands a blank, `is`,
  an arrow or a line break. The name is any that hides its value before `=` (`refresh_token`,
  `db_password`, `clientSecret`, `ENV GITHUB_TOKEN`), but for those listed below.

A login without a scheme, `name:password@host`, is one of these when:

- a port or a path (`host/x`, `host:/x`) follows the host, or a command that connects or a scheme without its slashes
  (`ssh:bob:x@host`, `jdbc:postgresql:bob:x@host`) stands before it, also when the host is an IPv6
  address in brackets, with or without a zone (`[fe80::1%en0]`); or
- the password has at least 6 characters, with a letter and a digit or one of `!$%^&*~+`, and the host
  is a name, an IPv4 address or an IPv6 address in brackets; or
- the password has at least 6 digits or those symbols and no letter, and the host is an address or a
  name with a dot in it.

Its password may hold a `:` or an `@`: it ends at the last `@` before a host.

A form in this list that is left visible is a bug. It is fixed with a test that fails without the
rule. The redactor stays linear in the text, and fails closed (ADR 0094).

**What the text can't tell is out of scope**, and is not a flaw:

- **A session id is a record's id.** `sessionId`, `session_id` and `session.id` name Polaris's and
  OpenTelemetry's records, and hiding them would leave traces that can't be followed. The names web
  servers use for a login's session (`JSESSIONID`, `sessid`, `X-Session-Id`, cookies) are hidden, `jSessionId` and `sessId` too.
- **`key` and `code` alone** name a map's key, a partition or an exit status. They are credentials in
  a URL's query, a form body or beside an OAuth grant, and with a qualifier (`api key`).
- **A word of letters only after a name and a blank**, as in `password reset`, is prose. In a whole
  netrc entry, or after `:` or `=`, it is hidden. A word in one case, without a digit, of under
  12 characters, or of hexadecimal digits only (a commit, a UUID, a digest) stays too.
- **Some names before a blank** name something else there, and need a `:` or `=`: `session` and names
  that end with it (a record's id), `pass` (a test's result), `auth` (a module), names that end in
  `.key`, `.token`, `.secret`, `.cookie` or `.credential` (files), a name after a `/` (a path) or a `$`
  (a variable's use), and a name of over 128 characters.
- **Whole words around one short number** after a compound name, as in `clientSecret
  OAuth2ClientProvider`, are a type or a variable. About one random value in 100 of 12 characters, and
  one in 2,000 of 21, reads like that too.
- **`name:word@host`** with a word of letters only, or a label that names an address, a package or a
  record, reads as that. With a port, a path or a command that connects, it is a login.
- **A short password before a bare host** reads as a time, a port or a version: `10:30@`,
  `host:8080@2x`, `bob:123@db.internal`. So do digits before a host without a dot (`job:202412@main`)
  and after a label that names a number (`ts:`, `pid:`, `build:`).
- **An HTML entity for the `=` in a URL's path** (`/token&#61;x`) ends the path, as its `#` does. In a
  query it is read.
- **Digits and a slash after a host** are a port and a path, as the URL standard reads them. Database,
  broker and mail URLs name no path with an `@`, so there they are a login, which ends at the last `@` before a `?` or `#`.
- **A vendor's prefix with another body**, or with a file's extension after it, is a name. `1//`, which
  starts Google's refresh tokens, is part of a path when a `/` stands right before it or after the token.
- **What a shell would run** stays visible in a command that someone approves: a word on the line after
  a name, or in round brackets, is a command there. Other text hides it. In the script
  of `sh -c`, `eval` or `node -e`, and in the words that `ssh` passes on, a login that no tool or
  `CONNECT` names holds no blank.
- **Text made to get past it.** The redactor protects against accidents, in text as tools and people
  write it.

**In doubt after a credential's name, it hides.** `session=started`, `pass=ok`, `token: 0`, and a
literal of more than three letters in `verifyToken("…")` go, although they may be harmless. States
after a `:` and lists of field names stay, because their words are a closed list.

## Consequences

- A value that must never be shown is given to Polaris as a secret, not left to these rules.
- A report against the redactor is checked against the first list. If it needs a new form, that form
  is added here; if it falls under the second list, it is dismissed with a pointer to this ADR.
- Hiding less is a change to this ADR too: the old and new redactor are compared on the test corpora
  and the repository's files, and no value hidden before may show without a reason.
