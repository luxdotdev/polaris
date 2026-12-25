---
status: proposed (ENG-1806)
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

- **a name**: a key, flag, header, column, element or call that names a credential, with its value;
- **a vendor's shape**: a documented prefix and a body of the vendor's length or, for a prefix that
  could start an ordinary name, a body with digits and both cases;
- **a grammar**: a login in a URL or before a host, or an argument whose place makes it a password
  (`htpasswd -b`, `rclone config`, `net use`, Redis's `AUTH`, netrc);
- **a random-looking word right after a credential's name**: at least 12 characters with digits and
  both cases.

A form in this list that is left visible is a bug. It is fixed with a test that fails without the
rule. The redactor stays linear in the text, and fails closed (ADR 0094).

**What the text can't tell is out of scope**, and is not a flaw:

- **A session id is a record's id.** `sessionId`, `session_id` and `session.id` name Polaris's and
  OpenTelemetry's records, and hiding them would leave traces that can't be followed. The names web
  servers use for a login's session (`JSESSIONID`, `sessid`, `X-Session-Id`, cookies) are hidden.
- **`key` and `code` alone** name a map's key, a partition or an exit status. They are credentials in
  a URL's query, a form body or beside an OAuth grant, and with a qualifier (`api key`).
- **A word of letters only after a name and a blank**, as in `password reset`, is prose. In a whole
  netrc entry, or after `:` or `=`, it is hidden.
- **`name:word@host`** with a word of letters only, or a label that names an address, a package or a
  record, reads as that. With a port, a path or a command that connects, it is a login.
- **Digits and a slash after a host** are a port and a path, as the URL standard reads them. Database,
  broker and mail URLs name no path with an `@`, so there they are a login.
- **A vendor's prefix with another body**, or with a file's extension after it, is a name.
- **A name spelled so that people read it and programs don't**, with invisible characters inside it.
  The redactor protects against accidents; text made to pass it can encode a value in any way.

**In doubt after a credential's name, it hides.** `session=started`, `pass=ok`, `token: 0`, and a
literal of more than three letters in `verifyToken("…")` go, although they may be harmless. States
after a `:` and lists of field names stay, because their words are a closed list.

## Consequences

- A value that must never be shown is given to Polaris as a secret, not left to these rules.
- A report against the redactor is checked against the first list. If it needs a new form, that form
  is added here; if it falls under the second list, it is dismissed with a pointer to this ADR.
- Hiding less is a change to this ADR too: the old and new redactor are compared on the test corpora
  and the repository's files, and no value hidden before may show without a reason.
